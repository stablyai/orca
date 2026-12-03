import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { createEmptyRateLimitState } from '../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { watchBotQuota } from './bot-quota-pause'
import { botQuotaIsLow } from './bot-quota-reading'

vi.mock('../runtime/rpc/methods/orchestration/messaging/bot-request-outcome', async (original) => ({
  ...(await original<object>()),
  dropUnreadBotRequests: vi.fn()
}))

afterEach(async () => {
  vi.useRealTimers()
  await closeTestStores()
  if (testState.dir) {
    rmSync(testState.dir, { recursive: true, force: true })
  }
})

function usage(provider: ProviderRateLimits['provider'], usedPercent: number): ProviderRateLimits {
  return {
    provider,
    status: 'ok',
    error: null,
    updatedAt: Date.now(),
    weekly: null,
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null }
  }
}

it('pauses the matching bot on a fresh reading below 1% and keeps it paused after a reset', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'bot-quota-'))
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1), toFake: ['Date'] })
  const store = createStore()
  store.updateSettings({ agentDefaultArgs: { codex: '--profile work -c model_provider=openai' } })
  const runtime = new OrcaRuntimeService(store)
  const codex = await runtime.bots.create({ name: 'Build', agent: 'codex' })
  const claude = await runtime.bots.create({ name: 'Review', agent: 'claude' })
  const other = await runtime.bots.create({ name: 'Design', agent: 'pi' })
  let state = createEmptyRateLimitState({ codex: usage('codex', 99), claude: usage('claude', 100) })
  let publish: ((state: RateLimitState) => void) | undefined
  vi.spyOn(runtime, 'resolveStructuredAgentAccountHome').mockResolvedValue({
    variable: 'CODEX_HOME',
    path: testState.dir
  })
  const stop = watchBotQuota(
    runtime,
    {
      usageReading: (meter) => state[meter],
      antigravityUsageAccountMatches: async () => false,
      addUsageViewer: () => () => {},
      onStateChange: (listener) => {
        publish = listener
        return () => {
          publish = undefined
        }
      }
    },
    {
      accountWitness: (provider) => provider,
      accountUsage: async (provider) =>
        provider === 'codex'
          ? {
              scope: 'selected',
              account: { key: 'selected', read: () => state.codex, refresh: () => false }
            }
          : undefined
    }
  )
  try {
    state = { ...state, codex: usage('codex', 99.1) }
    publish?.(state)
    await vi.waitFor(() =>
      expect(runtime.bots.list().find((bot) => bot.id === codex.id)?.paused).toBe(true)
    )
    state = { ...state, codex: usage('codex', 0) }
    publish?.(state)
    expect(runtime.bots.list().map((bot) => [bot.id, bot.paused])).toEqual([
      [codex.id, true],
      [claude.id, false],
      [other.id, false]
    ])
  } finally {
    stop()
  }
})

it('ignores 1% remaining, failed or expired readings, and a different model group', () => {
  const full = usage('claude', 100)
  const now = full.updatedAt
  const bot = { agent: 'claude' } as const
  expect(botQuotaIsLow(bot, { ...usage('claude', 99), updatedAt: now }, now)).toBe(false)
  expect(botQuotaIsLow(bot, { ...full, session: null }, now)).toBe(false)
  expect(botQuotaIsLow(bot, { ...full, status: 'error' }, now)).toBe(false)
  expect(botQuotaIsLow(bot, full, now + 60 * 60 * 1000)).toBe(false)
  expect(
    botQuotaIsLow(
      bot,
      {
        ...full,
        session: { usedPercent: 100, resetsAt: now, windowMinutes: 300, resetDescription: null }
      },
      now
    )
  ).toBe(false)
  const agy = usage('antigravity', 100)
  const gemini = { agent: 'antigravity', model: 'gemini-3.8-flash-low' } as const
  const buckets = ['Third Party Models', 'Gemini Models'].map((group, index) => ({
    group,
    name: group,
    windowMinutes: 300,
    resetDescription: null,
    resetsAt: null,
    usedPercent: index ? 50 : 100
  }))
  expect(botQuotaIsLow(gemini, { ...agy, buckets }, agy.updatedAt)).toBe(false)
  expect(botQuotaIsLow(gemini, { ...agy, buckets: buckets.slice(0, 1) }, agy.updatedAt)).toBe(false)
  expect(
    botQuotaIsLow(
      { agent: 'antigravity', model: 'gpt-oss-120b' },
      { ...agy, buckets },
      agy.updatedAt
    )
  ).toBe(true)
})
