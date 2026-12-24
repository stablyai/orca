import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  createCodexAccountRecord,
  createManagedAuth,
  encodeJwtPart
} from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import {
  classifyAccountUsage,
  isFableModel,
  latestAccountReading,
  resolveNextHostAccount,
  spentUntilKnownReset,
  usageRejectsLogin
} from './next-account-resolution'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import { earliestOtherCoolingDownAccountResetAt } from '../../runtime/agent-session/installation/usage-limit-account-usage'

const now = 1_800_000_000_000
const hostReading = {
  provider: 'claude',
  updatedAt: now - 86_400_000,
  status: 'ok',
  error: null,
  session: null,
  weekly: null,
  usageMetadata: { readingAccount: { accountId: 'backup', runtime: 'host', wslDistro: null } }
} satisfies ProviderRateLimits

it('matches Fable model names at the model boundary', () => {
  expect(isFableModel('Claude-FABLE-5')).toBe(true)
  expect(isFableModel('fable')).toBe(true)
  expect(isFableModel('claude-fabled')).toBe(false)
  expect(isFableModel(undefined)).toBe(false)
})

it('uses the latest reading attributed to the requested host account', () => {
  const latestHost = { ...hostReading, updatedAt: now - 1 }
  const wslReading = {
    ...hostReading,
    updatedAt: now,
    usageMetadata: { readingAccount: { accountId: 'backup', runtime: 'wsl', wslDistro: 'Ubuntu' } }
  } satisfies ProviderRateLimits
  const observations = indexAccountUsageObservations<ProviderRateLimits>(hostReading, [
    { accountId: 'backup', rateLimits: latestHost },
    { accountId: 'backup', rateLimits: wslReading }
  ])
  expect(latestAccountReading(observations, 'backup')).toBe(latestHost)
  expect(latestAccountReading(observations, 'other')).toBeNull()
})

it('uses the latest applicable finite spent reset until expiry or reauthentication', () => {
  const spent = { usedPercent: 100, resetsAt: null, windowMinutes: 300, resetDescription: null }
  const reading = {
    ...hostReading,
    session: spent,
    weekly: { ...spent, resetsAt: now + 60_000 },
    monthly: { ...spent, resetsAt: Infinity },
    fableWeekly: { ...spent, resetsAt: now + 120_000 }
  }
  const account = { lastAuthenticatedAt: reading.updatedAt }
  const reauthenticated = { lastAuthenticatedAt: reading.updatedAt + 1 }
  expect(spentUntilKnownReset(reading, account, undefined, now)).toBe(now + 60_000)
  expect(spentUntilKnownReset(reading, account, 'fableWeekly', now)).toBe(now + 120_000)
  expect(spentUntilKnownReset(reading, account, 'fableWeekly', now + 120_000)).toBeUndefined()
  expect(classifyAccountUsage(reading, account, 'fableWeekly', now)).toBe('spent')
  expect(classifyAccountUsage(reading, reauthenticated, 'fableWeekly', now)).toBe('unknown')
})

it('rejects a recorded sign-out through its timestamp', () => {
  const reading = {
    ...hostReading,
    status: 'error',
    usageMetadata: { ...hostReading.usageMetadata, signedOutAt: now }
  } satisfies ProviderRateLimits
  expect(usageRejectsLogin(reading, { lastAuthenticatedAt: now })).toBe(true)
  expect(usageRejectsLogin(reading, { lastAuthenticatedAt: now + 1 })).toBe(false)
})

it('picks an early-reset Codex account in saved order when two accounts are spent and two had stale weekly marks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-resolver-codex-early-reset-'))
  installFakeAppEnvironment({ getPath: () => root })
  const HOUR = 60 * 60_000
  const DAY = 24 * HOUR
  const STOP = Date.UTC(2026, 11, 24, 19, 10, 35)
  const jwt = (payload: Record<string, unknown>) =>
    [encodeJwtPart({ alg: 'none' }), encodeJwtPart(payload), ''].join('.')
  const mkCodex = (id: string) =>
    createCodexAccountRecord(
      id,
      `${id}@example.test`,
      id,
      createManagedAuth(
        root,
        id,
        JSON.stringify({
          auth_mode: 'chatgpt',
          tokens: {
            account_id: id,
            access_token: jwt({ exp: (STOP + DAY) / 1000 }),
            refresh_token: 'fixture-refresh',
            id_token: jwt({
              email: `${id}@example.test`,
              'https://api.openai.com/auth': { chatgpt_account_id: id, workspace_account_id: id }
            })
          }
        })
      )
    )
  const accounts = ['alpha', 'bravo', 'charlie', 'delta'].map(mkCodex)
  const weeklyReading = (
    accountId: string,
    usedPercent: number,
    updatedAt: number,
    resetsAt: number
  ): ProviderRateLimits => ({
    provider: 'codex',
    updatedAt,
    status: 'ok',
    error: null,
    session: {
      usedPercent: 0,
      windowMinutes: 300,
      resetsAt: updatedAt + 5 * HOUR,
      resetDescription: null
    },
    weekly: { usedPercent, windowMinutes: 10_080, resetsAt, resetDescription: null },
    usageMetadata: { readingAccount: { accountId, runtime: 'host', wslDistro: null } }
  })
  const cooldowns = {
    'v1:m:alpha:x.w.10080': Date.UTC(2026, 11, 30, 0, 0, 43),
    'v1:m:alpha:all': Date.UTC(2026, 11, 30, 0, 1, 0),
    'v1:m:bravo:x.w.10080': Date.UTC(2026, 11, 28, 12, 0, 0),
    'v1:m:charlie:x.w.10080': Date.UTC(2026, 11, 26, 21, 59, 16),
    'v1:m:delta:x.w.10080': Date.UTC(2026, 11, 30, 0, 22, 37)
  }
  const savedCopy = { ...cooldowns }
  const observations = indexAccountUsageObservations<ProviderRateLimits>(null, [
    {
      accountId: 'alpha',
      rateLimits: weeklyReading('alpha', 100, STOP - 60_000, Date.UTC(2026, 11, 30, 0, 0, 43))
    },
    {
      accountId: 'bravo',
      rateLimits: weeklyReading('bravo', 100, STOP - 60_000, Date.UTC(2026, 11, 28, 12, 0, 0))
    },
    {
      accountId: 'charlie',
      rateLimits: weeklyReading(
        'charlie',
        8,
        Date.UTC(2026, 11, 24, 18, 12, 47),
        Date.UTC(2026, 11, 31, 6, 2, 32)
      )
    },
    {
      accountId: 'delta',
      rateLimits: weeklyReading(
        'delta',
        35,
        Date.UTC(2026, 11, 24, 18, 12, 38),
        Date.UTC(2026, 11, 31, 12, 56, 40)
      )
    }
  ])
  const pick = (order: string[], activeId = 'alpha', obs = observations) =>
    resolveNextHostAccount({
      provider: 'codex',
      settings: {
        codexManagedAccounts: accounts,
        providerAccountOrder: { codex: order },
        accountFallbackCooldowns: { codex: {} }
      },
      observations: obs,
      cooldowns,
      launchEnv: {},
      activeAccount: { id: activeId, home: join(root, 'codex-accounts', activeId, 'home') },
      affectedChats: [],
      skipHistoryCheck: true,
      now: STOP
    })
  try {
    await expect(pick(['alpha', 'bravo', 'charlie', 'delta'])).resolves.toEqual({
      renewed: ['v1:m:charlie:x.w.10080'],
      candidate: { id: 'charlie', label: 'charlie@example.test' }
    })
    await expect(pick(['alpha', 'bravo', 'delta', 'charlie'])).resolves.toEqual({
      renewed: ['v1:m:delta:x.w.10080'],
      candidate: { id: 'delta', label: 'delta@example.test' }
    })
    const alphaRenewed = indexAccountUsageObservations<ProviderRateLimits>(null, [
      { accountId: 'alpha', rateLimits: weeklyReading('alpha', 0, STOP, STOP + 7 * DAY) },
      {
        accountId: 'bravo',
        rateLimits: weeklyReading('bravo', 100, STOP - 60_000, Date.UTC(2026, 11, 28, 12, 0, 0))
      },
      {
        accountId: 'delta',
        rateLimits: weeklyReading('delta', 100, STOP - 60_000, Date.UTC(2026, 11, 30, 0, 22, 37))
      }
    ])
    await expect(
      pick(['alpha', 'bravo', 'charlie', 'delta'], 'charlie', alphaRenewed)
    ).resolves.toEqual({
      renewed: ['v1:m:alpha:x.w.10080', 'v1:m:alpha:all'],
      candidate: { id: 'alpha', label: 'alpha@example.test' }
    })
    expect(cooldowns).toEqual(savedCopy)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('agrees across picker, target hold, and next-reset lookup 1ms before and at unnamed Codex window plausibility', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-resolver-codex-plausibility-'))
  installFakeAppEnvironment({ getPath: () => root })
  const MIN = 60_000
  const HOUR = 60 * MIN
  const DAY = 24 * HOUR
  const until = now + 6 * HOUR
  const at = now + 50 * MIN
  const before = at - 1
  const jwt = (payload: Record<string, unknown>) =>
    [encodeJwtPart({ alg: 'none' }), encodeJwtPart(payload), ''].join('.')
  const mkCodex = (id: string) =>
    createCodexAccountRecord(
      id,
      `${id}@example.test`,
      id,
      createManagedAuth(
        root,
        id,
        JSON.stringify({
          auth_mode: 'chatgpt',
          tokens: {
            account_id: id,
            access_token: jwt({ exp: (now + DAY) / 1000 }),
            refresh_token: 'fixture-refresh',
            id_token: jwt({
              email: `${id}@example.test`,
              'https://api.openai.com/auth': { chatgpt_account_id: id, workspace_account_id: id }
            })
          }
        })
      )
    )
  const [a, b] = ['a', 'b'].map(mkCodex)
  const reading: ProviderRateLimits = {
    provider: 'codex',
    updatedAt: now,
    status: 'ok',
    error: null,
    session: {
      windowMinutes: 300,
      usedPercent: 0,
      resetsAt: now + 4 * HOUR,
      resetDescription: null
    },
    weekly: {
      windowMinutes: 10_080,
      usedPercent: 8,
      resetsAt: now + 6 * DAY,
      resetDescription: null
    },
    usageMetadata: { readingAccount: { accountId: 'a', runtime: 'host', wslDistro: null } }
  }
  const observations = indexAccountUsageObservations<ProviderRateLimits>(reading, [])
  const settings = {
    automaticAccountSwitching: true,
    activeCodexManagedAccountId: 'b',
    codexManagedAccounts: [b, a],
    accountCooldowns: { codex: { 'v1:m:a:all': until } }
  }
  const service = {
    cachedAccountUsage: () => observations,
    cachedAntigravityAccounts: () => [],
    cachedUsageRevision: () => 1
  }
  const hold = switchTargetHold(
    'codex',
    () => settings,
    () => service
  )
  const pick = (t: number) =>
    resolveNextHostAccount({
      provider: 'codex',
      settings,
      observations,
      cooldowns: settings.accountCooldowns.codex,
      launchEnv: {},
      activeAccount: { id: 'b', home: b.managedHomePath },
      affectedChats: [],
      skipHistoryCheck: true,
      now: t
    })
  try {
    expect(hold('a', undefined, before)).toBeUndefined()
    expect(
      earliestOtherCoolingDownAccountResetAt('codex', settings, before, service)
    ).toBeUndefined()
    await expect(pick(before)).resolves.toEqual({
      renewed: ['v1:m:a:all'],
      candidate: { id: 'a', label: 'a@example.test' }
    })
    expect(hold('a', undefined, at)).toBe(until)
    expect(earliestOtherCoolingDownAccountResetAt('codex', settings, at, service)).toBe(until)
    await expect(pick(at)).resolves.toMatchObject({ reason: 'all-cooling-down' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
