import { describe, expect, it } from 'vitest'
import SyncDatabase from './sync-database'

describe('statement iterate', () => {
  it('resets the statement when the consumer stops early, so the table is not left locked', () => {
    const db = new SyncDatabase(':memory:')
    try {
      db.exec('CREATE TABLE t (x); INSERT INTO t VALUES (1), (2), (3)')
      for (const row of db.prepare('SELECT x FROM t').iterate()) {
        expect(row).toBeDefined()
        break
      }
      expect(() => db.exec('DROP TABLE t')).not.toThrow()
    } finally {
      db.close()
    }
  })

  it('survives cache eviction and DDL invalidation while an iterator is suspended mid-scan', () => {
    const db = new SyncDatabase(':memory:')
    try {
      db.exec('CREATE TABLE t (x); INSERT INTO t VALUES (1), (2), (3)')
      const seen: unknown[] = []
      for (const row of db.prepare('SELECT x FROM t ORDER BY x').iterate()) {
        seen.push(row.x)
        if (seen.length === 1) {
          expect(db.prepare('SELECT x FROM t ORDER BY x').get()).toEqual({ x: 1 })
          for (let i = 0; i < 260; i += 1) {
            db.prepare(`SELECT ${i} AS n`).get()
          }
          db.exec('CREATE TEMP TABLE scratch (y)')
        }
      }
      expect(seen).toEqual([1, 2, 3])
      expect(() => db.exec('DROP TABLE t')).not.toThrow()
    } finally {
      db.close()
    }
  })

  it('exits cleanly if the database closes while an iterator is suspended', () => {
    const db = new SyncDatabase(':memory:')
    db.exec('CREATE TABLE t (x); INSERT INTO t VALUES (1), (2)')
    expect(() => {
      for (const row of db.prepare('SELECT x FROM t ORDER BY x').iterate()) {
        expect(row.x).toBe(1)
        db.close()
        break
      }
    }).not.toThrow()
  })
})
