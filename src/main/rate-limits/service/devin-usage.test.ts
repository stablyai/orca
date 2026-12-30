import { expect, it, vi } from 'vitest'
import type * as AppEnvironmentModule from '#shared/app-lifecycle/app-environment'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { fetchDevinRateLimits } from '../providers/devin/devin-usage-fetcher'
import { ActiveReadings } from './active-readings'
import { CredentialChangeWatcher } from './credential-change-fingerprint'
import { DevinUsage } from './devin-usage'
import { FailureBackoff } from './failure-backoff'
import { ProviderUsageGate } from './provider-usage-gate'

const selection = vi.hoisted(() => ({ activeAccountId: 'a' }))
vi.mock('#shared/app-lifecycle/app-environment', async (original) => ({
  ...(await original<typeof AppEnvironmentModule>()),
  hasAppEnvironment: () => true
}))
vi.mock('../../managed-data-accounts/service', () => ({
  getManagedDataAccountService: () => ({ list: () => selection })
}))
vi.mock('../providers/devin/devin-usage-fetcher', () => ({ fetchDevinRateLimits: vi.fn() }))

it('discards an old request and suspended quota even when the same profile is reselected', async () => {
  const gate = new ProviderUsageGate()
  const readings = new ActiveReadings(
    { recordChanges() {} },
    () => {},
    () => undefined
  )
  const quota = new DevinUsage(gate, readings, new FailureBackoff(new CredentialChangeWatcher()))
  const result: ProviderRateLimits = {
    provider: 'devin',
    status: 'ok',
    updatedAt: 1,
    session: { usedPercent: 80, windowMinutes: 1440, resetsAt: null, resetDescription: null },
    weekly: null,
    error: null
  }
  const refresh = () => quota.refresh(new AbortController().signal, false)
  vi.mocked(fetchDevinRateLimits).mockResolvedValueOnce(result)
  await refresh()
  expect(readings.current.devin?.usageMetadata?.readingAccount?.accountId).toBe('a')
  gate.suspendReading('devin', readings.current.devin)

  const started = Promise.withResolvers<void>()
  const late = Promise.withResolvers<ProviderRateLimits>()
  vi.mocked(fetchDevinRateLimits).mockImplementationOnce(() => {
    started.resolve()
    return late.promise
  })
  const pending = refresh()
  await started.promise
  selection.activeAccountId = 'b'
  quota.syncSelection()
  expect(readings.current.devin).toBeNull()
  expect(gate.takeSuspendedReading('devin')).toBeNull()
  selection.activeAccountId = 'a'
  quota.syncSelection()
  late.resolve(result)
  await pending
  expect(readings.current.devin).toBeNull()

  vi.mocked(fetchDevinRateLimits).mockResolvedValueOnce(result)
  await refresh()
  expect(readings.current.devin?.session?.usedPercent).toBe(80)
  quota.clear()
  expect(readings.current.devin).toBeNull()
})
