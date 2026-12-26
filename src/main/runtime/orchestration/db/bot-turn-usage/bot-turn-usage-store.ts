// Each bot chat turn's token usage, for the bot's prompt cache hit rates (#50919). Main writes the
// rows; the reads in bot-turn-usage-reads.ts run only on the orchestration reader thread.

import type { OrchestrationDbConnection } from '../orchestration-db'
import type { AutomationRunUsage } from '../../../../../shared/automations/history/automation-run'

export const BOT_TURN_USAGE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bot_turn_usage (
  session_id  TEXT NOT NULL,
  turn_id     TEXT NOT NULL,
  bot_id      TEXT NOT NULL,
  -- 1 when the turn continued the chat's provider session; 0 for the turn that started it.
  resumed     INTEGER NOT NULL,
  -- AutomationRunUsage JSON.
  usage       TEXT NOT NULL,
  ended_at    INTEGER NOT NULL,
  PRIMARY KEY (session_id, turn_id)
);
CREATE INDEX IF NOT EXISTS idx_bot_turn_usage_ended ON bot_turn_usage(ended_at);
`

/** Turns older than this are left out and pruned. */
export const BOT_TURN_USAGE_WINDOW_MS = 30 * 24 * 60 * 60_000

export type BotTurnUsage = {
  sessionId: string
  turnId: string
  botId: string
  resumed: boolean
  usage: AutomationRunUsage
  endedAt: number
}

/** One turn's row, once; also prunes turns past the window. */
export function writeBotTurnUsage({ db }: OrchestrationDbConnection, turn: BotTurnUsage): void {
  db.prepare(
    `INSERT OR IGNORE INTO bot_turn_usage (session_id, turn_id, bot_id, resumed, usage, ended_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    turn.sessionId,
    turn.turnId,
    turn.botId,
    turn.resumed ? 1 : 0,
    JSON.stringify(turn.usage),
    turn.endedAt
  )
  db.prepare('DELETE FROM bot_turn_usage WHERE ended_at < ?').run(
    turn.endedAt - BOT_TURN_USAGE_WINDOW_MS
  )
}
