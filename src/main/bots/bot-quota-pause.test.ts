import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
import { BotUpdate } from '../../shared/rpc-contract/bots-lifecycle-params'
import { RateLimitService } from '../rate-limits/service/rate-limit-service'
import { usageLimitAccountSources } from '../runtime/agent-session/installation/usage-limit-account-usage'
import { botQuotaReadable, watchBotQuota } from './bot-quota-pause'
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
  const custom = await runtime.bots.create({ name: 'Deploy', agent: 'codex' })
  const disabled = await runtime.bots.create({ name: 'Document', agent: 'codex' })
  await runtime.bots.update(custom.id, { quotaPausePercent: 10 })
  await runtime.bots.update(disabled.id, { quotaPausePercent: 50, quotaPauseEnabled: false })
  let state = createEmptyRateLimitState({ codex: usage('codex', 90), claude: usage('claude', 100) })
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
        let revision = 0
        publish = (rateLimits) => listener({ rateLimits, usageRevision: ++revision })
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
    // Editing a bot rechecks the existing reading. Exactly 10% remaining didn't pause it.
    await runtime.bots.update(custom.id, { quotaPausePercent: 11 })
    await vi.waitFor(() =>
      expect(runtime.bots.list().find((bot) => bot.id === custom.id)?.paused).toBe(true)
    )
    expect(runtime.bots.list().find((bot) => bot.id === codex.id)?.paused).toBe(false)
    state = { ...state, codex: usage('codex', 100) }
    publish?.(state)
    await vi.waitFor(() =>
      expect(runtime.bots.list().find((bot) => bot.id === codex.id)?.paused).toBe(true)
    )
    state = { ...state, codex: usage('codex', 0) }
    publish?.(state)
    expect(runtime.bots.list().map((bot) => [bot.id, bot.paused])).toEqual([
      [codex.id, true],
      [claude.id, false],
      [other.id, false],
      [custom.id, true],
      [disabled.id, false]
    ])
    const paused = runtime.bots.list().find((bot) => bot.id === custom.id)
    expect(paused?.quotaPauseCause?.percent).toBe(11)
    const at = paused?.quotaPauseCause?.at
    const edited = await runtime.bots.update(custom.id, { quotaPausePercent: 5 })
    expect(edited.quotaPauseCause).toEqual(paused?.quotaPauseCause)
    const resumed = await runtime.bots.update(custom.id, {
      paused: false,
      resumeQuotaPauseAt: at,
      quotaPauseEnabled: false
    })
    expect(resumed).toMatchObject({ paused: false, quotaPauseEnabled: false, quotaPausePercent: 5 })
    expect(resumed.quotaPauseCause).toBeUndefined()
    await runtime.bots.update(custom.id, { paused: true })
    await expect(
      runtime.bots.update(custom.id, { paused: false, resumeQuotaPauseAt: at })
    ).rejects.toThrow('pause state changed')
    expect(runtime.bots.list().find((bot) => bot.id === custom.id)?.paused).toBe(true)
  } finally {
    stop()
  }
})

it('validates bot quota settings on update, including the strict threshold boundary', () => {
  const update = (quotaPausePercent: number) =>
    BotUpdate.safeParse({ botId: 'one', updates: { quotaPausePercent, quotaPauseEnabled: false } })
  for (const percent of [0, -1, 1.5, 101]) {
    expect(update(percent).success).toBe(false)
  }
  expect(update(1).success).toBe(true)
  expect(update(100).success).toBe(true)
  const bot = { agent: 'codex', quotaPausePercent: 10 } as const
  for (const [used, low] of [
    [90, false],
    [90.1, true]
  ] as const) {
    const reading = usage('codex', used)
    expect(botQuotaIsLow(bot, reading, reading.updatedAt)).toBe(low)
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

it('only reports a reading for the bot’s current billing setup, independent of its saved switch', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'bot-quota-'))
  const store = createStore()
  const runtime = new OrcaRuntimeService(store)
  const bot = await runtime.bots.create({ name: 'Build', agent: 'codex' })
  const reading = usage('codex', 0)
  let current: ProviderRateLimits | null = reading
  let account = { home: testState.dir, provenance: 'host' }
  const rates = new RateLimitService()
  vi.spyOn(rates, 'usageReading').mockImplementation(() => current)
  vi.spyOn(rates, 'usageReadingAccount').mockImplementation(() => account)
  vi.spyOn(runtime, 'getUsageRateLimits').mockReturnValue(rates)
  const sources = usageLimitAccountSources({
    rateLimits: () => rates,
    settings: () => store.getSettings(),
    shellEnvironment: async () => ({}),
    shellEnvironmentRevision: () => 0,
    claudeLaunchEnv: () => ({})
  })
  vi.spyOn(runtime, 'resolveStructuredAgentAccountHome').mockResolvedValue({
    variable: 'CODEX_HOME',
    path: testState.dir
  })
  vi.spyOn(runtime, 'usageAccountSources').mockReturnValue(sources)
  const read = (target = bot) => botQuotaReadable(runtime, target)
  await expect(read()).resolves.toBe(true)
  await expect(read({ ...bot, quotaPauseEnabled: false })).resolves.toBe(true)
  await expect(read({ ...bot, agent: 'pi' })).resolves.toBe(false)
  account = { ...account, home: join(testState.dir, 'other-account') }
  await expect(read()).resolves.toBe(false)
  account = { ...account, home: testState.dir }
  current = null
  await expect(read()).resolves.toBe(false)
  current = { ...reading, updatedAt: 0 }
  await expect(read()).resolves.toBe(false)
  current = reading
  writeFileSync(join(testState.dir, 'config.toml'), 'model_provider = "custom"')
  await expect(read()).resolves.toBe(false)
  rmSync(join(testState.dir, 'config.toml'))
  writeFileSync(
    join(testState.dir, 'auth.json'),
    JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'fixture' })
  )
  await expect(read()).resolves.toBe(false)
  writeFileSync(join(testState.dir, 'auth.json'), '{}')
  await expect(read()).resolves.toBe(false)
})
