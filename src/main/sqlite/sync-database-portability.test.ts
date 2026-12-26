import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from './sync-database'

const directories: string[] = []
const databases: SyncDatabase[] = []

function fixture(): string {
  const directory = mkdtempSync(join(tmpdir(), 'orca-sqlite-runtime-'))
  directories.push(directory)
  return directory
}

function open(path: string): SyncDatabase {
  const db = new SyncDatabase(path)
  databases.push(db)
  return db
}

afterEach(() => {
  for (const database of databases.splice(0)) {
    try {
      database.close()
    } catch {
      // A close-contract test already released this connection.
    }
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('SQLite runtime contract', () => {
  it('restarts an interrupted cached iterator without skipping its failed row', () => {
    const db = open(':memory:')
    db.exec('CREATE TABLE rows(value INTEGER); INSERT INTO rows VALUES(1),(2),(3)')
    const statement = db.prepare('SELECT value FROM rows ORDER BY value')
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(() => {
        for (const row of statement.iterate()) {
          expect(row.value).toBe(1)
          throw new Error('invalid row')
        }
      }).toThrow('invalid row')
    }
    expect([...statement.iterate()]).toEqual([{ value: 1 }, { value: 2 }, { value: 3 }])
    db.exec('DROP TABLE rows')
  })

  it('preserves 64-bit integers and rejects rounding in every reader by default', () => {
    const db = open(':memory:')
    const statement = db.prepare('SELECT ? AS integer')
    for (const value of [
      -(1n << 63n),
      -(1n << 63n) + 1n,
      -(1n << 53n),
      1n << 53n,
      (1n << 53n) + 1n,
      (1n << 63n) - 1n
    ]) {
      expect(() => statement.get(value)).toThrow(RangeError)
      expect(() => statement.all(value)).toThrow(RangeError)
      expect(() => [...statement.iterate(value)]).toThrow(RangeError)
      statement.setReadBigInts(true)
      expect(statement.get(value)).toEqual({ integer: value })
      expect(statement.all(value)).toEqual([{ integer: value }])
      expect([...statement.iterate(value)]).toEqual([{ integer: value }])
      statement.setReadBigInts(false)
    }
  })

  it('distinguishes large REAL values from INTEGER values in the same column', () => {
    const db = open(':memory:')
    db.exec('CREATE TABLE values_by_type(value); INSERT INTO values_by_type VALUES(1)')
    const statement = db.prepare('SELECT value FROM values_by_type')
    for (const readBigInts of [false, true, false]) {
      statement.setReadBigInts(readBigInts)
      db.exec('DELETE FROM values_by_type; INSERT INTO values_by_type VALUES(9007199254740991)')
      const safe = readBigInts ? 9007199254740991n : Number.MAX_SAFE_INTEGER
      expect(statement.get()).toEqual({ value: safe })
      db.exec(
        'DELETE FROM values_by_type; INSERT INTO values_by_type VALUES(CAST(-9223372036854775808 AS REAL))'
      )
      const real = { value: Number(-(1n << 63n)) }
      expect(statement.get()).toEqual(real)
      expect(statement.all()).toEqual([real])
      expect([...statement.iterate()]).toEqual([real])
      db.exec('DELETE FROM values_by_type; INSERT INTO values_by_type VALUES(-9223372036854775808)')
      if (readBigInts) {
        expect(statement.get()).toEqual({ value: -(1n << 63n) })
      } else {
        expect(() => statement.get()).toThrow(RangeError)
        expect(() => statement.all()).toThrow(RangeError)
        expect(() => [...statement.iterate()]).toThrow(RangeError)
      }
    }
  })

  it('preserves large write metadata without reporting a committed write as failed', () => {
    const db = open(':memory:')
    db.exec('CREATE TABLE items(id INTEGER PRIMARY KEY)')
    const rowid = 9007199254740993n
    expect(db.prepare('INSERT INTO items VALUES(?)').run(rowid)).toEqual({
      changes: 1,
      lastInsertRowid: rowid
    })
    expect(db.prepare('UPDATE items SET id=id').run()).toEqual({
      changes: 1,
      lastInsertRowid: rowid
    })
    const statement = db.prepare('SELECT id FROM items')
    statement.setReadBigInts(true)
    expect(statement.all()).toEqual([{ id: rowid }])
  })

  it('refuses missing databases and changes through read-only connections', () => {
    const path = join(fixture(), 'database.db')
    for (const input of [path, pathToFileURL(path), Buffer.from(path)]) {
      expect(() => new SyncDatabase(input, { fileMustExist: true })).toThrow()
      expect(() => new SyncDatabase(input, { readonly: true, fileMustExist: true })).toThrow()
      expect(existsSync(path)).toBe(false)
    }
    const writer = open(path)
    writer.exec('CREATE TABLE items(id INTEGER PRIMARY KEY)')
    const reader = new SyncDatabase(path, { readonly: true, timeout: 4321 })
    databases.push(reader)
    expect(reader.pragma('busy_timeout', { simple: true })).toBe(4321)
    expect(() => reader.exec('INSERT INTO items VALUES(1)')).toThrow()
    expect(writer.pragma('busy_timeout', { simple: true })).toBe(0)
  })

  it('refuses an active transaction before creating any backup destination', async () => {
    const directory = fixture()
    const db = open(join(directory, 'database.db'))
    db.exec(
      'CREATE TABLE items(id INTEGER PRIMARY KEY); BEGIN IMMEDIATE; INSERT INTO items VALUES(1)'
    )
    const target = join(directory, 'backup.db')
    await expect(db.backup(target)).rejects.toThrow(/idle/)
    expect(existsSync(target)).toBe(false)
    db.exec('ROLLBACK')
  })
})
