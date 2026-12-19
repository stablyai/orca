import { expect, it } from 'vitest'
import { indexAccountUsageObservations } from '../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { WorkerTokenUsage } from '../../../../native-chat/agent-session-wire/observations/worker-token-usage'
import { workerAccountQuota } from './worker-usage'

it('keeps quota on the launched account and omits expired windows and identifying data', () => {
  const record = {
    provider: 'codex',
    currentFence: 2,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceKind: 'folder',
      workspaceId: 'w'
    },
    launchedAccount: {
      fence: 2,
      route: 'managed',
      accountId: 'worker',
      accountHome: { variable: 'CODEX_HOME', path: '/private' }
    }
  } as const
  const reading = (accountId: string, usedPercent: number): ProviderRateLimits => ({
    provider: 'codex',
    status: 'ok',
    updatedAt: 100,
    error: null,
    session: { usedPercent, windowMinutes: 300, resetsAt: 200, resetDescription: 'private' },
    weekly: { usedPercent: 88, windowMinutes: 10080, resetsAt: 120, resetDescription: null },
    usageMetadata: { readingAccount: { accountId, runtime: 'host', wslDistro: null } }
  })
  const limits = {
    cachedAccountUsage: () =>
      indexAccountUsageObservations(reading('selected', 5), [
        { accountId: 'worker', rateLimits: reading('worker', 75) }
      ])
  }
  expect(workerAccountQuota(record, limits, 150)).toStrictEqual({
    observedAt: 100,
    session: { remainingPercent: 25, windowMinutes: 300, resetsAt: 200 },
    weekly: undefined,
    monthly: undefined
  })
  expect(workerAccountQuota(record, limits, 200)).toBeUndefined()
  expect(workerAccountQuota({ ...record, currentFence: 3 }, limits, 150)).toBeUndefined()
  expect(
    workerAccountQuota({ ...record, location: { ...record.location, wslDistro: 'a' } }, limits, 150)
  ).toBeUndefined()
})

it('counts one response once across blocks and keeps its revised output count', () => {
  const usage = new WorkerTokenUsage()
  expect(usage.snapshot()).toBeUndefined()
  const first = {
    inputTokens: 30,
    cacheReadInputTokens: 60,
    cacheCreationInputTokens: 10,
    outputTokens: 1
  }
  usage.observeResponse('first', first)
  usage.observeResponse('second', first)
  usage.observeResponse('first', { ...first, outputTokens: 10 })
  usage.observeResponse('first', first)
  expect(usage.snapshot()).toEqual({
    inputTokens: 200,
    cachedInputTokens: 120,
    outputTokens: 11,
    totalTokens: 211
  })
})
