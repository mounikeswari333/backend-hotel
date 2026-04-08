const path = require("path");
const fs = require("fs");
const { open } = require("sqlite");
const sqlite3 = require("sqlite3");

const cities = require("./data/cities.json");
const hotels = require("./data/hotels.json");
const rooms = require("./data/rooms.json");

const dbPath = path.join(__dirname, "..", "hotel_booking.sqlite");

async function initializeDatabase() {
  const db = await open({
    filename: dbPath,
    driver: sqlite3.Database,
  });

  await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_number TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL,
      price REAL NOT NULL,
      city TEXT NOT NULL,
      hotel_name TEXT NOT NULL,
      image_url TEXT
    );

    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      room_id INTEGER NOT NULL,
      check_in TEXT NOT NULL,
      check_out TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'BOOKED',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (room_id) REFERENCES rooms(id)
    );
  `);

  const insertRoom = await db.prepare(
    `INSERT OR IGNORE INTO rooms (room_number, type, price, city, hotel_name, image_url) VALUES (?, ?, ?, ?, ?, ?)`,
  );

  for (const room of rooms) {
    await insertRoom.run(
      room.room_number,
      room.type,
      room.price,
      room.city,
      room.hotel_name,
      room.image_url,
    );
  }

  await insertRoom.finalize();

  return db;
}

function getStaticData() {
  return {
    cities,
    hotels,
  };
}

module.exports = {
  initializeDatabase,
  getStaticData,
};
