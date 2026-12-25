import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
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
import { makeCodexAccounts, makeReading } from './automatic-switch.test-fixture'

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

const HOUR = 60 * 60_000
const DAY = 24 * HOUR

type ResolveInput = Parameters<typeof resolveNextHostAccount>[0]
type PickInput = Pick<ResolveInput, 'observations' | 'cooldowns'> & {
  active: string
  order?: string[]
  at?: number
}

function codexPicker(ids: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'orca-resolver-early-reset-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const accounts = makeCodexAccounts(root, ids)
  const pick = ({ active, order = ids, at = now, ...input }: PickInput) =>
    resolveNextHostAccount({
      ...input,
      provider: 'codex',
      settings: { codexManagedAccounts: accounts, providerAccountOrder: { codex: order } },
      launchEnv: {},
      activeAccount: { id: active, home: accounts.find((a) => a.id === active)!.managedHomePath },
      affectedChats: [],
      skipHistoryCheck: true,
      recordsRenewed: true,
      now: at
    })
  return { accounts, pick }
}

it('picks the first account in saved order that an early reset freed', async () => {
  const { pick } = codexPicker(['a', 'b', 'c', 'd'])
  const week = (id: string) => `v1:m:${id}:x.w.10080`
  const [aEnds, bEnds, cEnds, dEnds] = [5.2, 3.7, 2.1, 5.3].map((days) => now + days * DAY)
  const cooldowns = {
    [week('a')]: aEnds,
    'v1:m:a:all': aEnds + 17_000,
    [week('b')]: bEnds,
    [week('c')]: cEnds,
    [week('d')]: dEnds
  }
  const saved = { ...cooldowns }
  const usage = (readings: Record<string, readonly [number, number]>) => ({
    cooldowns,
    observations: indexAccountUsageObservations(
      null,
      Object.entries(readings).map(([accountId, weekly]) => {
        const at = { session: [0, now + 4 * HOUR] as const, weekly, updatedAt: now - HOUR }
        return { accountId, rateLimits: makeReading('codex', accountId, at) }
      })
    )
  })
  const freed = usage({
    a: [100, aEnds],
    b: [100, bEnds],
    c: [8, now + 6.5 * DAY],
    d: [35, now + 6.7 * DAY]
  })
  expect(await pick({ ...freed, active: 'a' })).toEqual({
    renewed: [week('c')],
    candidate: { id: 'c', label: 'c@example.test' }
  })
  expect(await pick({ ...freed, active: 'a', order: ['a', 'b', 'd', 'c'] })).toMatchObject({
    renewed: [week('d')],
    candidate: { id: 'd' }
  })
  const firstFreed = usage({ a: [0, now + 7 * DAY], b: [100, bEnds], d: [100, dEnds] })
  expect(await pick({ ...firstFreed, active: 'c' })).toMatchObject({
    renewed: [week('a'), 'v1:m:a:all'],
    candidate: { id: 'a' }
  })
  expect(cooldowns).toEqual(saved)
})

it('blocks an unnamed mark everywhere from the moment its 5h window could explain it', async () => {
  const { accounts, pick } = codexPicker(['b', 'a'])
  const until = now + 6 * HOUR
  const at = now + 50 * 60_000
  const reading = makeReading('codex', 'a', {
    session: [0, now + 4 * HOUR],
    weekly: [8, now + 6 * DAY],
    updatedAt: now
  })
  const observations = indexAccountUsageObservations(reading, [])
  const cooldowns = { 'v1:m:a:all': until }
  const settings = {
    automaticAccountSwitching: true,
    activeCodexManagedAccountId: 'b',
    codexManagedAccounts: accounts,
    accountCooldowns: { codex: cooldowns }
  }
  const service = {
    cachedAccountUsage: () => observations,
    cachedAntigravityAccounts: () => [],
    cachedUsageRevision: () => 1
  }
  const [getSettings, getService] = [() => settings, () => service]
  const hold = switchTargetHold('codex', getSettings, getService)
  const nextReset = (t: number) =>
    earliestOtherCoolingDownAccountResetAt('codex', settings, t, service)
  const pickAt = (t: number) => pick({ observations, cooldowns, active: 'b', at: t })
  expect([hold('a', undefined, at - 1), nextReset(at - 1)]).toEqual([undefined, undefined])
  expect(await pickAt(at - 1)).toMatchObject({ candidate: { id: 'a' }, renewed: ['v1:m:a:all'] })
  expect([hold('a', undefined, at), nextReset(at)]).toEqual([until, until])
  expect(await pickAt(at)).toMatchObject({ reason: 'all-cooling-down' })
})
