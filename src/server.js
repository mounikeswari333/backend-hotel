require("dotenv").config();

const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { initializeDatabase, getStaticData } = require("./db");
const authMiddleware = require("./middleware/authMiddleware");

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

const isInvalidDateRange = (checkIn, checkOut) => {
  if (!checkIn || !checkOut) return true;
  return new Date(checkOut) <= new Date(checkIn);
};

const buildRoomFilters = (query) => {
  const conditions = [];
  const params = [];

  if (query.city) {
    conditions.push("r.city = ?");
    params.push(query.city);
  }

  if (query.type && query.type !== "All") {
    conditions.push("r.type = ?");
    params.push(query.type);
  }

  if (query.minPrice) {
    conditions.push("r.price >= ?");
    params.push(Number(query.minPrice));
  }

  if (query.maxPrice) {
    conditions.push("r.price <= ?");
    params.push(Number(query.maxPrice));
  }

  if (query.search) {
    conditions.push(
      "(r.hotel_name LIKE ? OR r.room_number LIKE ? OR r.city LIKE ?)",
    );
    const q = `%${query.search}%`;
    params.push(q, q, q);
  }

  return {
    whereClause: conditions.length ? `WHERE ${conditions.join(" AND ")}` : "",
    params,
  };
};

const hasOverlap = async (
  db,
  roomId,
  checkIn,
  checkOut,
  excludeBookingId = null,
) => {
  let sql = `
    SELECT id FROM bookings
    WHERE room_id = ?
      AND status = 'BOOKED'
      AND (? <= check_out AND ? >= check_in)
  `;
  const params = [roomId, checkIn, checkOut];

  if (excludeBookingId) {
    sql += " AND id != ?";
    params.push(excludeBookingId);
  }

  const conflict = await db.get(sql, params);
  return Boolean(conflict);
};

initializeDatabase()
  .then((db) => {
    app.get("/api/health", (_req, res) => {
      res.json({ message: "Hotel Booking API is running" });
    });

    app.get("/api/cities", (_req, res) => {
      const { cities } = getStaticData();
      res.json(cities);
    });

    app.get("/api/hotels", (req, res) => {
      const { hotels } = getStaticData();
      const filtered = req.query.city
        ? hotels.filter((hotel) => hotel.city === req.query.city)
        : hotels;

      res.json(filtered);
    });

    app.get("/api/rooms", async (req, res) => {
      try {
        const { whereClause, params } = buildRoomFilters(req.query);
        const rooms = await db.all(
          `SELECT r.* FROM rooms r ${whereClause} ORDER BY r.price ASC`,
          params,
        );

        if (!req.query.checkIn || !req.query.checkOut) {
          const mapped = rooms.map((room) => ({ ...room, available: true }));
          return res.json(mapped);
        }

        if (isInvalidDateRange(req.query.checkIn, req.query.checkOut)) {
          return res
            .status(400)
            .json({ message: "Check-out must be after check-in." });
        }

        const roomIds = rooms.map((room) => room.id);
        if (!roomIds.length) return res.json([]);

        const placeholders = roomIds.map(() => "?").join(",");
        const conflicts = await db.all(
          `
            SELECT DISTINCT room_id
            FROM bookings
            WHERE room_id IN (${placeholders})
              AND status = 'BOOKED'
              AND (? <= check_out AND ? >= check_in)
          `,
          [...roomIds, req.query.checkIn, req.query.checkOut],
        );

        const conflictSet = new Set(conflicts.map((item) => item.room_id));

        const mapped = rooms.map((room) => ({
          ...room,
          available: !conflictSet.has(room.id),
        }));

        if (req.query.availableOnly === "true") {
          return res.json(mapped.filter((room) => room.available));
        }

        return res.json(mapped);
      } catch (error) {
        return res
          .status(500)
          .json({ message: "Failed to fetch rooms", error: error.message });
      }
    });

    app.post("/api/register", async (req, res) => {
      const { name, email, password } = req.body;

      if (!name || !email || !password) {
        return res
          .status(400)
          .json({ message: "Name, email and password are required" });
      }

      try {
        const existing = await db.get("SELECT id FROM users WHERE email = ?", [
          email,
        ]);
        if (existing) {
          return res.status(409).json({ message: "Email already registered" });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        const result = await db.run(
          "INSERT INTO users (name, email, password) VALUES (?, ?, ?)",
          [name, email, hashedPassword],
        );

        const token = jwt.sign(
          { id: result.lastID, email },
          process.env.JWT_SECRET || "hotel-secret-key",
          { expiresIn: "1d" },
        );

        return res.status(201).json({
          token,
          user: { id: result.lastID, name, email },
        });
      } catch (error) {
        return res
          .status(500)
          .json({ message: "Registration failed", error: error.message });
      }
    });

    app.post("/api/login", async (req, res) => {
      const { email, password } = req.body;

      if (!email || !password) {
        return res
          .status(400)
          .json({ message: "Email and password are required" });
      }

      try {
        const user = await db.get("SELECT * FROM users WHERE email = ?", [
          email,
        ]);
        if (!user) {
          return res.status(401).json({ message: "Invalid credentials" });
        }

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
          return res.status(401).json({ message: "Invalid credentials" });
        }

        const token = jwt.sign(
          { id: user.id, email: user.email },
          process.env.JWT_SECRET || "hotel-secret-key",
          { expiresIn: "1d" },
        );

        return res.json({
          token,
          user: { id: user.id, name: user.name, email: user.email },
        });
      } catch (error) {
        return res
          .status(500)
          .json({ message: "Login failed", error: error.message });
      }
    });

    app.get("/api/bookings", authMiddleware, async (req, res) => {
      try {
        const bookings = await db.all(
          `
          SELECT b.id, b.room_id, b.check_in, b.check_out, b.status, b.created_at,
                 r.room_number, r.type, r.price, r.city, r.hotel_name, r.image_url
          FROM bookings b
          JOIN rooms r ON r.id = b.room_id
          WHERE b.user_id = ?
          ORDER BY b.created_at DESC
          `,
          [req.user.id],
        );

        return res.json(bookings);
      } catch (error) {
        return res
          .status(500)
          .json({ message: "Failed to fetch bookings", error: error.message });
      }
    });

    app.post("/api/book", authMiddleware, async (req, res) => {
      const {
        room_id: roomId,
        check_in: checkIn,
        check_out: checkOut,
      } = req.body;

      if (!roomId || !checkIn || !checkOut) {
        return res
          .status(400)
          .json({ message: "room_id, check_in and check_out are required" });
      }

      if (isInvalidDateRange(checkIn, checkOut)) {
        return res
          .status(400)
          .json({ message: "Check-out must be after check-in." });
      }

      try {
        const room = await db.get("SELECT * FROM rooms WHERE id = ?", [roomId]);
        if (!room) {
          return res.status(404).json({ message: "Room not found" });
        }

        const conflict = await hasOverlap(db, roomId, checkIn, checkOut);
        if (conflict) {
          return res
            .status(409)
            .json({
              message: "Room is already booked for the selected dates.",
            });
        }

        const result = await db.run(
          `INSERT INTO bookings (user_id, room_id, check_in, check_out, status)
           VALUES (?, ?, ?, ?, 'BOOKED')`,
          [req.user.id, roomId, checkIn, checkOut],
        );

        return res
          .status(201)
          .json({ message: "Booking created", bookingId: result.lastID });
      } catch (error) {
        return res
          .status(500)
          .json({ message: "Booking failed", error: error.message });
      }
    });

    app.put("/api/booking/:id", authMiddleware, async (req, res) => {
      const bookingId = Number(req.params.id);
      const { check_in: checkIn, check_out: checkOut } = req.body;

      if (!checkIn || !checkOut) {
        return res
          .status(400)
          .json({ message: "check_in and check_out are required" });
      }

      if (isInvalidDateRange(checkIn, checkOut)) {
        return res
          .status(400)
          .json({ message: "Check-out must be after check-in." });
      }

      try {
        const booking = await db.get(
          "SELECT * FROM bookings WHERE id = ? AND user_id = ?",
          [bookingId, req.user.id],
        );

        if (!booking) {
          return res.status(404).json({ message: "Booking not found" });
        }

        if (booking.status === "CANCELED") {
          return res
            .status(400)
            .json({ message: "Canceled booking cannot be edited." });
        }

        const conflict = await hasOverlap(
          db,
          booking.room_id,
          checkIn,
          checkOut,
          bookingId,
        );

        if (conflict) {
          return res
            .status(409)
            .json({ message: "Selected dates are not available." });
        }

        await db.run(
          "UPDATE bookings SET check_in = ?, check_out = ? WHERE id = ?",
          [checkIn, checkOut, bookingId],
        );

        return res.json({ message: "Booking updated successfully" });
      } catch (error) {
        return res
          .status(500)
          .json({ message: "Failed to update booking", error: error.message });
      }
    });

    app.delete("/api/booking/:id", authMiddleware, async (req, res) => {
      const bookingId = Number(req.params.id);

      try {
        const booking = await db.get(
          "SELECT * FROM bookings WHERE id = ? AND user_id = ?",
          [bookingId, req.user.id],
        );

        if (!booking) {
          return res.status(404).json({ message: "Booking not found" });
        }

        await db.run("UPDATE bookings SET status = 'CANCELED' WHERE id = ?", [
          bookingId,
        ]);
        return res.json({ message: "Booking canceled successfully" });
      } catch (error) {
        return res
          .status(500)
          .json({ message: "Failed to cancel booking", error: error.message });
      }
    });

    app.listen(PORT, () => {
      // eslint-disable-next-line no-console
      console.log(`Server running on http://localhost:${PORT}`);
    });
  })
  .catch((error) => {
    // eslint-disable-next-line no-console
    console.error("Database initialization failed", error);
    process.exit(1);
  });
