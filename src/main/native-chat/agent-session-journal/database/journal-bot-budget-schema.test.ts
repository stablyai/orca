import { expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { ensureJournalBotBudgetSchema } from './journal-bot-budget-schema'

it('rolls back interrupted gap-column upgrades and recovers a legacy half-applied upgrade', () => {
  const db = new Database(':memory:')
  try {
    db.exec(`CREATE TABLE bot_budget_unavailable(
      bot_id TEXT NOT NULL,source_id TEXT NOT NULL,started_at INTEGER NOT NULL,completed_at INTEGER,
      PRIMARY KEY(bot_id,source_id));
      INSERT INTO bot_budget_unavailable VALUES('bot','closed',100,200),('bot','open',300,NULL);
      CREATE TRIGGER interrupt_gap_backfill BEFORE UPDATE ON bot_budget_unavailable
      BEGIN SELECT RAISE(ABORT,'interrupted gap backfill'); END;`)
    expect(() => ensureJournalBotBudgetSchema(db, 0)).toThrow('interrupted gap backfill')
    expect(db.isTransaction).toBe(false)
    expect(
      db
        .prepare('PRAGMA table_info(bot_budget_unavailable)')
        .all()
        .map((column) => column.name)
    ).toEqual(['bot_id', 'source_id', 'started_at', 'completed_at'])
    db.exec(
      "DROP TRIGGER interrupt_gap_backfill; ALTER TABLE bot_budget_unavailable ADD COLUMN incarnation TEXT NOT NULL DEFAULT ''"
    )
    db.exec('BEGIN IMMEDIATE')
    ensureJournalBotBudgetSchema(db, 0)
    expect(db.isTransaction).toBe(true)
    db.exec('COMMIT')
    ensureJournalBotBudgetSchema(db, 0)
    expect(
      db
        .prepare(
          'SELECT source_id,incarnation,observed_at FROM bot_budget_unavailable ORDER BY source_id'
        )
        .all()
    ).toEqual([
      { source_id: 'closed', incarnation: '', observed_at: 200 },
      { source_id: 'open', incarnation: '', observed_at: 300 }
    ])
  } finally {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
    db.close()
  }
})
