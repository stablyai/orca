import { afterEach, describe, expect, it } from 'vitest'
import type { AutomationRunUsage } from '../../../../../shared/automations/history/automation-run'
import { OrchestrationDb } from '../orchestration-db'
import { readBotTurnLastEndedAt, readBotTurnPromptCache } from './bot-turn-usage-reads'
import { writeBotTurnUsage } from './bot-turn-usage-store'

const DAY = 24 * 60 * 60_000
const NOW = Date.parse('2026-06-01T12:00:00Z')

const usage = (read: number): AutomationRunUsage => ({
  status: 'known',
  provider: 'grok',
  model: null,
  inputTokens: 50_000 - read,
  outputTokens: 100,
  cacheReadTokens: read,
  cacheWriteTokens: 0,
  reasoningOutputTokens: null,
  totalTokens: null,
  estimatedCostUsd: null,
  estimatedCostSource: null,
  providerSessionId: 'provider-session',
  attribution: 'provider_session_time_window',
  collectedAt: NOW,
  unavailableReason: null,
  unavailableMessage: null
})

const dbs: OrchestrationDb[] = []
afterEach(() => {
  for (const db of dbs.splice(0)) {
    db.close()
  }
})

describe('bot chat turn usage', () => {
  it('keeps one row per turn, splits first and resumed per bot, and prunes old turns', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const turn = (turnId: string, resumed: boolean, read: number, endedAt: number) =>
      writeBotTurnUsage(db, {
        sessionId: 'chat-1',
        turnId,
        botId: 'bot-1',
        resumed,
        usage: usage(read),
        endedAt
      })
    turn('old', true, 50_000, NOW - 40 * DAY)
    turn('t1', false, 10_000, NOW - 2_000)
    turn('t1', false, 49_000, NOW - 1_000)
    turn('t2', true, 45_000, NOW)

    const { byBot, byProvider } = readBotTurnPromptCache(db, { now: NOW })
    const [bot] = byBot
    expect(bot.botId).toBe('bot-1')
    // Both breakdowns count the same turns.
    expect(byProvider.map(({ summary }) => summary)).toEqual([bot.summary])
    expect(bot.summary.first).toMatchObject({ runs: 1, cacheReadTokens: 10_000 })
    expect(bot.summary.resumed).toMatchObject({ runs: 1, cacheReadTokens: 45_000 })
    const count: Record<string, unknown> | undefined = db.db
      .prepare('SELECT COUNT(*) AS n FROM bot_turn_usage')
      .get()
    expect(count?.n).toBe(2)
    // A chat whose turn cutoff dropped from memory reads it back here, from turns before its own.
    expect(readBotTurnLastEndedAt(db, { sessionId: 'chat-1', before: NOW + 1 })).toBe(NOW)
    expect(readBotTurnLastEndedAt(db, { sessionId: 'chat-1', before: NOW })).toBe(NOW - 2_000)
    expect(readBotTurnLastEndedAt(db, { sessionId: 'chat-2', before: NOW + 1 })).toBeNull()
  })
})
