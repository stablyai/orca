import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  readWslProviderUsage,
  requestWslOwnerUsage,
  subscribeWslOwnerUsage,
  wslProviderUsageKey
} from './wsl-owner-usage-store'

function copilotReading(accountId: string): ProviderRateLimits {
  return {
    provider: 'copilot',
    session: { usedPercent: 25, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'ok',
    usageMetadata: { account: { id: accountId, email: null } }
  }
}

describe('wsl-owner-usage-store', () => {
  const unsubscribes: (() => void)[] = []

  afterEach(() => {
    while (unsubscribes.length > 0) {
      unsubscribes.pop()?.()
    }
    vi.unstubAllGlobals()
  })

  it('replaces a cached Copilot reading with unreachable when an attributed probe fails', async () => {
    const prior = copilotReading('octocat')
    const readUsageForRuntimeTarget = vi
      .fn()
      .mockResolvedValueOnce({
        copilot: { accountId: null, reading: prior }
      })
      .mockResolvedValueOnce({
        copilot: { accountId: null, reading: null, probeFailed: true }
      })
    vi.stubGlobal('window', {
      api: { rateLimits: { readUsageForRuntimeTarget } }
    })

    const key = wslProviderUsageKey('Ubuntu', 'copilot', null)
    unsubscribes.push(subscribeWslOwnerUsage(key, () => undefined))

    await requestWslOwnerUsage('Ubuntu', { copilot: null })
    expect(readWslProviderUsage(key)?.usage).toEqual({ kind: 'read', reading: prior })

    await requestWslOwnerUsage('Ubuntu', { copilot: null }, true)
    expect(readWslProviderUsage(key)?.usage).toEqual({ kind: 'failed', reason: 'unreachable' })
    expect(readWslProviderUsage(key)?.errorStreak).toBe(1)
  })

  it('retains a cached Copilot reading when the whole batch read rejects', async () => {
    const prior = copilotReading('octocat')
    const readUsageForRuntimeTarget = vi
      .fn()
      .mockResolvedValueOnce({
        copilot: { accountId: null, reading: prior }
      })
      .mockRejectedValueOnce(new Error('ipc disconnected'))
    vi.stubGlobal('window', {
      api: { rateLimits: { readUsageForRuntimeTarget } }
    })

    const key = wslProviderUsageKey('Ubuntu', 'copilot', null)
    unsubscribes.push(subscribeWslOwnerUsage(key, () => undefined))

    await requestWslOwnerUsage('Ubuntu', { copilot: null })
    expect(readWslProviderUsage(key)?.usage).toEqual({ kind: 'read', reading: prior })

    await requestWslOwnerUsage('Ubuntu', { copilot: null }, true)
    expect(readWslProviderUsage(key)?.usage).toEqual({ kind: 'read', reading: prior })
    expect(readWslProviderUsage(key)?.errorStreak).toBe(1)
  })
})
