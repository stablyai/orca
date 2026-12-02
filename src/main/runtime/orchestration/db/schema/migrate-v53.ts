import type { OrchestrationDb } from '../orchestration-db'

/** Nullable open-hold markers on `bot_requests`, written only by builds that maintain them and
 *  cleared once each request settles. Pure additive DDL (no history rewrite). */
export function migrateV53(this: OrchestrationDb, current: number): void {
  if (current >= 53) {
    return
  }
  for (const [column, type] of [
    ['open_from_session', 'TEXT'],
    ['open_sequence', 'INTEGER'],
    ['open_handoff_to_bot', 'TEXT']
  ] as const) {
    if (!this.hasColumn('bot_requests', column)) {
      this.db.exec(`ALTER TABLE bot_requests ADD COLUMN ${column} ${type}`)
    }
  }
  this.db.exec(`
    DROP INDEX IF EXISTS idx_bot_requests_open_from_session;
    CREATE INDEX IF NOT EXISTS idx_bot_requests_open_from_session
      ON bot_requests(open_from_session, open_sequence DESC)
      WHERE open_from_session IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_bot_requests_open_from_bot
      ON bot_requests(from_bot_id)
      WHERE open_from_session IS NOT NULL;
    DROP INDEX IF EXISTS idx_bot_requests_open_handoff_to_bot;
    CREATE INDEX IF NOT EXISTS idx_bot_requests_open_handoff_to_bot
      ON bot_requests(open_handoff_to_bot, taken_by)
      WHERE open_handoff_to_bot IS NOT NULL;
  `)
}
