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
})
