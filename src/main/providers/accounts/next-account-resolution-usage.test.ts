import { expect, it } from 'vitest'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  classifyAccountUsage,
  isFableModel,
  latestAccountReading,
  spentUntilKnownReset,
  usageRejectsLogin
} from './next-account-resolution'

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

it('keeps a known Fable limit through a failed attempt until reset', () => {
  const spent = {
    ...hostReading,
    fableWeekly: {
      usedPercent: 100,
      resetsAt: now + 60000,
      windowMinutes: 300,
      resetDescription: null
    }
  }
  const failed = {
    ...hostReading,
    status: 'error',
    updatedAt: now,
    error: 'offline',
    usageMetadata: { attemptedAccount: hostReading.usageMetadata.readingAccount }
  } satisfies ProviderRateLimits
  const obs = indexAccountUsageObservations<ProviderRateLimits>(failed, [
    { accountId: 'backup', rateLimits: spent }
  ])
  const latest = latestAccountReading(obs, 'backup')
  const auth = { lastAuthenticatedAt: spent.updatedAt }
  expect(classifyAccountUsage(latest, auth, 'fableWeekly', now)).toBe('spent')
  expect(classifyAccountUsage(latest, auth, undefined, now)).toBe('unknown')
  expect(classifyAccountUsage(latest, auth, 'fableWeekly', now + 60000)).toBe('unknown')
  const signedOut = { ...failed, usageMetadata: { ...failed.usageMetadata, signedOutAt: now } }
  const after = indexAccountUsageObservations<ProviderRateLimits>(signedOut, [
    { accountId: 'backup', rateLimits: spent }
  ])
  expect(usageRejectsLogin(latestAccountReading(after, 'backup'), auth)).toBe(true)
})
