// Each bot chat turn's token usage, for the bot's prompt cache hit rates (#50919). The reads run on
// the orchestration reader thread (or in place for in-memory test DBs).

import type { OrchestrationDbConnection } from '../orchestration-db'
import type { AutomationRunUsage } from '../../../../../shared/automations/history/automation-run'
import {
  promptCacheTokens,
  summarizePromptCache,
  type PromptCacheSummary
} from '../../../../../shared/agent-usage/prompt-cache/prompt-cache-stats'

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
const BOT_TURN_USAGE_WINDOW_MS = 30 * 24 * 60 * 60_000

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

type Row = Record<string, unknown>
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null

function parseUsage(value: unknown): AutomationRunUsage | null {
  if (typeof value !== 'string') {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(value)
    if (!isRow(parsed) || typeof parsed.status !== 'string') {
      return null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only writeBotTurnUsage writes the column, from an AutomationRunUsage.
    return parsed as AutomationRunUsage
  } catch {
    return null
  }
}

/** When the chat's newest turn recorded before `before` ended; null when none is. A later turn may
 *  already be recorded, and its end is no cutoff for an earlier one. */
export function readBotTurnLastEndedAt(
  { db }: OrchestrationDbConnection,
  { sessionId, before }: { sessionId: string; before: number }
): number | null {
  const row: Row | undefined = db
    .prepare(
      'SELECT MAX(ended_at) AS ended_at FROM bot_turn_usage WHERE session_id = ? AND ended_at < ?'
    )
    .get(sessionId, before)
  return typeof row?.ended_at === 'number' ? row.ended_at : null
}

type Turn = { botId: string; resumed: boolean; usage: AutomationRunUsage }

/** Hit rates of `turns`, per group the key names. */
function summarizeTurns(
  turns: readonly Turn[],
  keyOf: (turn: Turn) => string
): { turn: Turn; summary: PromptCacheSummary }[] {
  const groups = new Map<string, Turn[]>()
  for (const turn of turns) {
    const key = keyOf(turn)
    const group = groups.get(key)
    if (group) {
      group.push(turn)
    } else {
      groups.set(key, [turn])
    }
  }
  return [...groups.values()].map((group) => ({
    turn: group[0],
    summary: summarizePromptCache(
      group.map(({ resumed, usage }) => ({
        resumed,
        tokens: usage.status === 'known' ? promptCacheTokens(usage) : null
      }))
    )
  }))
}

/** Hit rates over the window per bot and per provider, from one read so both count the same turns;
 *  a null provider names none Orca meters. */
export function readBotTurnPromptCache(
  { db }: OrchestrationDbConnection,
  { now }: { now: number }
): {
  byBot: { botId: string; summary: PromptCacheSummary }[]
  byProvider: { provider: string | null; summary: PromptCacheSummary }[]
} {
  const rows: Row[] = db
    .prepare('SELECT bot_id, resumed, usage FROM bot_turn_usage WHERE ended_at >= ?')
    .all(now - BOT_TURN_USAGE_WINDOW_MS)
  const turns = rows.flatMap((row): Turn[] => {
    const usage = parseUsage(row.usage)
    return typeof row.bot_id === 'string' && usage
      ? [{ botId: row.bot_id, resumed: row.resumed === 1, usage }]
      : []
  })
  return {
    byBot: summarizeTurns(turns, (turn) => turn.botId).map(({ turn, summary }) => ({
      botId: turn.botId,
      summary
    })),
    byProvider: summarizeTurns(turns, (turn) => turn.usage.provider ?? '').map(
      ({ turn, summary }) => ({ provider: turn.usage.provider, summary })
    )
  }
}
