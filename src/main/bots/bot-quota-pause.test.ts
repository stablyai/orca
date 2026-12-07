import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { RateLimitService } from '../rate-limits/service/rate-limit-service'
import { RuntimeAccountController } from '../runtime/agent-session/environment/runtime-account-controller'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { watchBotQuota } from './bot-quota-pause'
import { botQuotaBelowThreshold } from './bot-quota-reading'

const now = Date.UTC(2026, 0, 1)

beforeEach(() => {
  vi.useFakeTimers({ now, toFake: ['Date'] })
})

function usage(usedPercent: number): ProviderRateLimits {
  return {
    provider: 'codex',
    status: 'ok',
    error: null,
    updatedAt: now,
    weekly: null,
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null }
  }
}

class HostRates extends RateLimitService {
  get subscribed() {
    return this.usagePublication.hasListeners
  }

  publish(home: string, used: number): void {
    const reading = usage(used)
    this.rememberUsageReadingAccount('codex', { runtime: 'host' }, home, 'host')
    this.state.codex = reading
    this.publishAccountUsage({
      provider: 'codex',
      accountId: null,
      rateLimits: reading,
      isFetching: false
    })
  }
}

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await closeTestStores()
  if (testState.dir) {
    rmSync(testState.dir, { recursive: true, force: true })
  }
})

it('requires a fresh window below 1% that applies to the model', () => {
  const reading = usage(99)
  const low = { ...reading.session!, usedPercent: 99.5 }
  expect(botQuotaBelowThreshold(reading, undefined)).toBe(false)
  for (const window of ['session', 'weekly', 'monthly']) {
    expect(botQuotaBelowThreshold({ ...reading, [window]: low }, undefined)).toBe(true)
  }
  const claude = { ...reading, provider: 'claude', fableWeekly: low } as const
  expect(botQuotaBelowThreshold(claude, 'claude-fable-5')).toBe(true)
  expect(botQuotaBelowThreshold(claude, 'claude-opus-5')).toBe(false)
  for (const invalid of [
    { ...usage(100), status: 'error' } as const,
    { ...usage(100), updatedAt: now - 3600000 },
    { ...reading, session: { ...low, resetsAt: now } }
  ]) {
    expect(botQuotaBelowThreshold(invalid, undefined)).toBe(false)
  }
})

it('pauses only for the bot account, releases its final subscription and stays paused after reset', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'bot-quota-'))
  const store = createStore()
  const runtime = new OrcaRuntimeService(store)
  const rates = new HostRates()
  rates.setAccountUsageDeltasEnabled(() => true)
  const bot = await runtime.bots.create({ name: 'Build', agent: 'codex' })
  const other = await runtime.bots.create({ name: 'Other', agent: 'pi' })
  rates.publish(join(testState.dir, 'another-account'), 100)
  vi.spyOn(runtime, 'resolveStructuredAgentAccountHome').mockResolvedValue({
    variable: 'CODEX_HOME',
    path: testState.dir
  })
  vi.spyOn(RuntimeAccountController.prototype, 'usageRateLimits').mockReturnValue(rates)
  const lookup = vi.spyOn(runtime.usageAccountSources, 'accountUsage')
  const stop = watchBotQuota(runtime, rates)
  try {
    await vi.waitFor(() => expect(lookup.mock.settledResults[0]?.type).toBe('fulfilled'))
    expect((await runtime.bots.update(bot.id, () => null)).paused).toBe(false)
    expect(rates.subscribed).toBe(true)
    store.updateSettings({ automaticAccountSwitching: true }, { notifyListeners: true })
    expect(rates.subscribed).toBe(false)
    rates.publish(testState.dir, 100)
    expect((await runtime.bots.update(bot.id, () => null)).paused).toBe(false)
    store.updateSettings({ automaticAccountSwitching: false }, { notifyListeners: true })
    await vi.waitFor(() =>
      expect(runtime.bots.list().find((b) => b.id === bot.id)?.paused).toBe(true)
    )
    expect(rates.subscribed).toBe(false)
    expect(runtime.bots.list().map((b) => [b.id, b.paused])).toEqual([
      [bot.id, true],
      [other.id, false]
    ])
    rates.publish(testState.dir, 0)
    await runtime.bots.update(other.id, { agent: 'codex' })
    expect(rates.subscribed).toBe(true)
    expect(runtime.bots.list().find((b) => b.id === bot.id)?.paused).toBe(true)
  } finally {
    stop()
  }
})
