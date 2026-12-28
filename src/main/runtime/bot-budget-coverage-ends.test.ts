import { expect, it } from 'vitest'
import Database from '../sqlite/sync-database'
import { ensureJournalBotBudgetSchema } from '../native-chat/agent-session-journal/database/journal-bot-budget-schema'
import { recordBotBudgetUnavailable } from '../native-chat/agent-session-journal/bot-budget-policy'
import { applyJournalBotBudgetMaintenance } from '../native-chat/agent-session-journal/journal-bot-budget-maintenance'
import { BotBudgetCoverageEnds } from './bot-budget-coverage-ends'

it('retains failed certified ends, attempts remaining sources, and retries their original physical time', async () => {
  const db = new Database(':memory:')
  const observedAt = 1800000000000
  ensureJournalBotBudgetSchema(db, 0)
  try {
    db.exec('BEGIN IMMEDIATE')
    for (const sourceId of ['terminal-token:retry', 'terminal-token:other']) {
      recordBotBudgetUnavailable(db, {
        botId: 'bot',
        sourceId,
        now: observedAt - 1000,
        active: true
      })
    }
    db.exec('COMMIT')
    db.exec(`CREATE TRIGGER refuse_first_end BEFORE INSERT ON bot_budget_source_ends
      WHEN NEW.source_id='terminal-token:retry' BEGIN SELECT RAISE(FAIL,'storage temporarily unavailable'); END`)
    const ends = new BotBudgetCoverageEnds(
      async ({ sourceId, now }) => {
        db.exec('BEGIN IMMEDIATE')
        try {
          applyJournalBotBudgetMaintenance(db, {
            kind: 'bot-budget-unavailable-end',
            sourceId,
            now
          })
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      },
      () => {}
    )
    await ends.record([
      { sourceId: 'terminal-token:retry', now: observedAt },
      { sourceId: 'terminal-token:other', now: observedAt }
    ])
    expect(
      db
        .prepare('SELECT source_id,completed_at FROM bot_budget_unavailable ORDER BY source_id')
        .all()
    ).toEqual([
      { source_id: 'terminal-token:other', completed_at: observedAt },
      { source_id: 'terminal-token:retry', completed_at: null }
    ])
    db.exec('DROP TRIGGER refuse_first_end')
    await ends.flush()
    expect(
      db
        .prepare(
          "SELECT completed_at FROM bot_budget_unavailable WHERE source_id='terminal-token:retry'"
        )
        .get()?.completed_at
    ).toBe(observedAt)
  } finally {
    db.close()
  }
})
