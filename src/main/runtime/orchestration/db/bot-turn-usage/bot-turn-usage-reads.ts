// The bot chat turn usage reads; only the orchestration reader thread runs them.

import type { OrchestrationDbConnection } from '../orchestration-db'
import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import {
  promptCacheTokens,
  summarizePromptCache,
  type PromptCacheSummary
} from '#shared/agent-usage/prompt-cache/prompt-cache-stats'
import { BOT_TURN_USAGE_WINDOW_MS } from './bot-turn-usage-store'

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

export type LastBotTurn = { endedAt: number; providerSessionId: string | null }

/** When the chat's newest turn recorded before `before` ended, and the provider session it ran on;
 *  null when none is. A later turn may already be recorded, and its end is no cutoff for an earlier one. */
export function readLastBotTurn(
  { db }: OrchestrationDbConnection,
  { sessionId, before }: { sessionId: string; before: number }
): LastBotTurn | null {
  const row: Row | undefined = db
    .prepare(
      `SELECT ended_at, usage FROM bot_turn_usage
        WHERE session_id = ? AND ended_at < ? ORDER BY ended_at DESC LIMIT 1`
    )
    .get(sessionId, before)
  return typeof row?.ended_at === 'number'
    ? { endedAt: row.ended_at, providerSessionId: parseUsage(row.usage)?.providerSessionId ?? null }
    : null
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
