import { expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { selectRunSetup } from '../providers/accounts/subscription-fallback'
import { withoutBackupsOn } from '../../shared/bots/settings/bot-agent-setup'
import { retryScheduledStart, type AutomationTriggerRunContext } from './automation-trigger-runs'

const now = 5_000_000
const claude = { agent: 'claude' as const }
const codex = { agent: 'codex' as const }
const gemini = { agent: 'antigravity' as const, launch: { model: 'gemini-example' } }
const windowAt = (usedPercent: number) => ({
  usedPercent,
  windowMinutes: 300,
  resetsAt: now + 1000,
  resetDescription: null
})
function reading(
  provider: ProviderRateLimits['provider'],
  usedPercent: number
): ProviderRateLimits {
  return {
    provider,
    status: 'ok',
    error: null,
    updatedAt: now,
    session: null,
    weekly: windowAt(usedPercent)
  }
}

it('rechecks both directions on every run, including inherited model limits', () => {
  const usage = new Map<string, ProviderRateLimits>([
    ['claude', reading('claude', 100)],
    ['codex', reading('codex', 25)]
  ])
  const read = (agent: string) => usage.get(agent) ?? null
  expect(selectRunSetup(claude, codex, undefined, read, now)).toBe(codex)
  expect(selectRunSetup(claude, codex, undefined, read, now + 1000)).toBe('primary')
  usage.set('codex', reading('codex', 100))
  usage.set('claude', { ...reading('claude', 25), fableWeekly: windowAt(100) })
  const settings = { agentLaunchChoices: { claude: { model: 'claude-fable-5-2' } } }
  expect(selectRunSetup(codex, claude, undefined, read, now, settings)).toBe('defer')
  const override = { ...claude, launch: { model: 'claude-sonnet-4-6' } }
  expect(selectRunSetup(codex, override, undefined, read, now, settings)).toBe(override)
  usage.set('codex', reading('codex', 10))
  expect(selectRunSetup(claude, codex, undefined, read, now, settings)).toBe(codex)
  expect(selectRunSetup(override, codex, undefined, read, now, settings)).toBe('primary')
})

it('uses the first available backup, checking only Gemini buckets on Antigravity', () => {
  const usage = new Map<string, ProviderRateLimits>([
    ['claude', reading('claude', 100)],
    ['codex', reading('codex', 100)]
  ])
  const read = (agent: string) => usage.get(agent) ?? null
  const choose = () => selectRunSetup(claude, codex, gemini, read, now)
  const buckets = ['gemini-weekly', 'gemini-5h', '3p-weekly'].map((id) => ({
    id,
    name: id,
    ...windowAt(id === '3p-weekly' ? 100 : 25)
  }))
  usage.set('antigravity', { ...reading('antigravity', 100), buckets })
  expect(choose()).toBe(gemini)
  usage.set('codex', reading('codex', 5))
  expect(choose()).toBe(codex)
  usage.set('codex', reading('codex', 100))
  Object.assign(buckets[1], { usedPercent: 0, remainingFraction: 1, resetsAt: null })
  expect(choose()).toBe(gemini)
  Object.assign(buckets[1], { ...windowAt(100), remainingFraction: 0.004 })
  expect(choose()).toBe(gemini)
  Object.assign(buckets[1], { remainingFraction: 0 })
  expect(choose()).toBe('defer')
  usage.set('claude', { ...reading('claude', 0), session: windowAt(12), weekly: null })
  expect(selectRunSetup(codex, claude, undefined, read, now)).toBe('primary')
  Object.assign(buckets[1], { remainingFraction: 0.5, usedPercent: 50 })
  expect(selectRunSetup(codex, claude, gemini, read, now)).toBe(gemini)
  usage.set('claude', reading('claude', 100))
  buckets.splice(1, 1)
  expect(choose()).toBe('primary')
  usage.set('claude', reading('claude', 12))
  expect(choose()).toBe('primary')
})

it('separates stale windows from affirmative evidence of exhaustion', () => {
  const exhausted = reading('claude', 100)
  const backup = reading('codex', 20)
  const usage = new Map([
    ['claude', exhausted],
    ['codex', backup]
  ])
  exhausted.session = { ...windowAt(0), resetsAt: now - 1 }
  const choose = () => selectRunSetup(claude, codex, undefined, (p) => usage.get(p) ?? null, now)
  expect(choose()).toBe(codex)
  backup.weekly = { ...windowAt(20), observedAt: 1 }
  expect(choose()).toBe('primary')
  backup.weekly = windowAt(20)
  exhausted.weekly = { ...windowAt(100), observedAt: 1 }
  expect(choose()).toBe('primary')
})

it('requires fresh, clean, finite readings and refuses duplicate providers', () => {
  for (const extra of [
    { status: 'error' as const },
    { updatedAt: 1 },
    { error: 'failed' },
    { usageMetadata: { apiKeyBilling: true as const } },
    { weekly: windowAt(Number.NaN) },
    { weekly: windowAt(101) },
    { weekly: { ...windowAt(99), resetsAt: null } }
  ]) {
    for (const provider of ['codex', 'claude']) {
      const read = (p: string) => ({
        ...reading(p === 'codex' ? 'codex' : 'claude', p === 'codex' ? 5 : 100),
        ...(provider === p ? extra : {})
      })
      expect(selectRunSetup(claude, codex, undefined, read, now)).toBe('primary')
    }
  }
  expect(
    selectRunSetup(
      claude,
      codex,
      claude,
      () => {
        throw new Error('unreachable')
      },
      now
    )
  ).toBe('primary')
})

it('requires the selected model window and both windows on a partial Claude update', () => {
  const fable = { ...claude, launch: { model: 'claude-fable-5-2' } }
  let sample = reading('claude', 42)
  const read = (agent: string) => (agent === 'claude' ? sample : reading('codex', 100))
  expect(selectRunSetup(codex, fable, undefined, read, now)).toBe('primary')
  sample = { ...sample, fableWeekly: windowAt(4) }
  expect(selectRunSetup(codex, fable, undefined, read, now)).toBe(fable)
  sample = { ...sample, usageMetadata: { source: 'live-session' } }
  expect(selectRunSetup(codex, claude, undefined, read, now)).toBe('primary')
  sample = { ...sample, weekly: windowAt(100) }
  expect(selectRunSetup(codex, claude, undefined, read, now)).toBe('defer')
  sample = { ...sample, weekly: windowAt(50), session: windowAt(7) }
  expect(selectRunSetup(codex, claude, undefined, read, now)).toBe(claude)
})

it('keeps the remaining backups usable after a bot switch lands its inherited agent on one', () => {
  const base = { botId: 'bot', runsIn: 'new' as const, resultsTo: 'chat' as const }
  const stale = { ...base, fallbackSetup: codex, secondFallbackSetup: gemini }
  const target = withoutBackupsOn(stale, 'codex')
  expect(target).toEqual({ ...base, fallbackSetup: gemini })
  expect(withoutBackupsOn({ ...stale, agentSetup: codex }, 'codex').fallbackSetup).toBe(codex)
  expect(withoutBackupsOn({ ...base, fallbackSetup: codex }, 'codex')).toEqual(base)
  const buckets = ['gemini-weekly', 'gemini-5h'].map((id) => ({ id, name: id, ...windowAt(25) }))
  const usage = new Map<string, ProviderRateLimits>([
    ['codex', reading('codex', 100)],
    ['antigravity', { ...reading('antigravity', 25), buckets }]
  ])
  const read = (agent: string) => usage.get(agent) ?? null
  expect(selectRunSetup(codex, codex, gemini, read, now)).toBe('primary')
  expect(selectRunSetup(codex, target.fallbackSetup!, target.secondFallbackSetup, read, now)).toBe(
    gemini
  )
})

it('holds the retry of a failed start while every subscription is spent', async () => {
  const scheduledFor = now - 3 * 60_000
  const failed = {
    trigger: 'scheduled',
    status: 'dispatch_failed',
    retryableStartFailure: true,
    scheduledFor,
    createdAt: scheduledFor
  }
  const createRun = vi.fn(async () => failed)
  let spent = true
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a retry reads only these members
  const ctx = {
    store: {
      listAutomationRuns: () => [failed],
      parts: {
        automations: {
          getLatestAutomationOccurrence: () => scheduledFor,
          getAutomationScheduleSpreadMs: () => 0
        }
      }
    },
    runs: { createRun },
    wakeGateDelayMs: 0,
    deferForQuota: () => spent,
    describeRefusal: async () => null,
    resolveTarget: () => ({}),
    launch: () => {}
  } as unknown as AutomationTriggerRunContext
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a retry reads only these fields
  const automation = {
    id: 'a',
    missedRunGraceMinutes: 60,
    bot: { fallbackSetup: codex }
  } as unknown as Parameters<typeof retryScheduledStart>[1]

  await retryScheduledStart(ctx, automation, scheduledFor, now)
  expect(createRun).not.toHaveBeenCalled()
  spent = false
  await retryScheduledStart(ctx, automation, scheduledFor, now)
  expect(createRun).toHaveBeenCalledOnce()
})
