import { describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { fetchInactiveClaudeAccountUsage } from '../providers/claude/claude-managed-account-usage'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import { RateLimitService } from './rate-limit-service'
import { INACTIVE_ACCOUNT_FETCH_CONCURRENCY } from './service-inactive-accounts'

vi.mock('../providers/grok/grok-auth', () => ({
  readGrokAuthSession: () => ({ status: 'missing' })
}))
vi.mock('../providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: vi.fn()
}))
vi.mock('../providers/codex/codex-fetcher', () => ({ fetchCodexRateLimits: vi.fn() }))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

const FIXED_NOW_MS = 1_775_000_000_000

function okReading(provider: 'codex' | 'claude', usedPercent: number): ProviderRateLimits {
  return {
    provider,
    status: 'ok',
    session: null,
    weekly: {
      usedPercent,
      windowMinutes: 10_080,
      resetsAt: FIXED_NOW_MS + 3_600_000,
      resetDescription: null
    },
    updatedAt: FIXED_NOW_MS,
    error: null
  }
}

describe('RateLimitServiceInactiveAccounts concurrency and batching', () => {
  it('caps parallel inactive Codex reads at INACTIVE_ACCOUNT_FETCH_CONCURRENCY and pushes once per batch', async () => {
    const service = new RateLimitService()
    service.setProviderUsagePolicyResolver(() => 'enabled')
    const ids = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6']
    service.setInactiveCodexAccountsResolver(() =>
      ids.map((id) => ({
        id,
        resolveHome: async () => ({ kind: 'ready', managedHomePath: `/tmp/${id}` })
      }))
    )

    let active = 0
    let peak = 0
    const pending: (() => void)[] = []
    vi.mocked(fetchCodexRateLimits).mockReset()
    vi.mocked(fetchCodexRateLimits).mockImplementation(async (opts) => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise<void>((resolve) => {
        pending.push(() => {
          active -= 1
          resolve()
        })
      })
      const idx = ids.findIndex((id) => opts?.codexHomePath?.endsWith(id))
      return okReading('codex', 10 + idx * 10)
    })

    let pushCount = 0
    const unsub = service.onStateChange(() => {
      pushCount += 1
    })

    try {
      const run = service.fetchInactiveCodexAccountsOnOpen(true)
      await vi.waitFor(() => {
        expect(pending).toHaveLength(INACTIVE_ACCOUNT_FETCH_CONCURRENCY)
      })
      expect(peak).toBe(INACTIVE_ACCOUNT_FETCH_CONCURRENCY)
      // Only the initial batch-start push has fired.
      expect(pushCount).toBe(1)

      // Release wave 1; wave 2 should start up to the same cap without pushing or exposing partial results.
      pending.splice(0).forEach((fn) => fn())
      await vi.waitFor(() => {
        expect(pending).toHaveLength(INACTIVE_ACCOUNT_FETCH_CONCURRENCY)
      })
      expect(peak).toBe(INACTIVE_ACCOUNT_FETCH_CONCURRENCY)
      expect(pushCount).toBe(1)
      expect(
        (await service.getState()).inactiveCodexAccounts.every(
          (a) => a.isFetching && a.rateLimits === null
        )
      ).toBe(true)

      pending.splice(0).forEach((fn) => fn())
      await run

      // One batch-start push + one batch-complete push (no 1-by-1 mid-batch churn).
      await vi.waitFor(() => {
        expect(pushCount).toBe(2)
      })
      const state = await service.getState()
      expect(state.inactiveCodexAccounts).toHaveLength(6)
      expect(
        state.inactiveCodexAccounts.every((a) => !a.isFetching && a.rateLimits?.status === 'ok')
      ).toBe(true)
    } finally {
      unsub()
      service.stop()
    }
  })

  it('caps parallel inactive Claude reads at INACTIVE_ACCOUNT_FETCH_CONCURRENCY and pushes once per batch', async () => {
    const service = new RateLimitService()
    service.setProviderUsagePolicyResolver(() => 'enabled')
    const ids = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']
    service.setInactiveClaudeAccountsResolver(() => ids.map((id) => ({ id })))

    let active = 0
    let peak = 0
    const pending: (() => void)[] = []
    vi.mocked(fetchInactiveClaudeAccountUsage).mockReset()
    vi.mocked(fetchInactiveClaudeAccountUsage).mockImplementation(async (account) => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise<void>((resolve) => {
        pending.push(() => {
          active -= 1
          resolve()
        })
      })
      return okReading('claude', 20 + ids.indexOf(account.id) * 5)
    })

    let pushCount = 0
    const unsub = service.onStateChange(() => {
      pushCount += 1
    })

    try {
      const run = service.fetchInactiveClaudeAccountsOnOpen(false, true)
      await vi.waitFor(() => {
        expect(pending).toHaveLength(INACTIVE_ACCOUNT_FETCH_CONCURRENCY)
      })
      expect(peak).toBe(INACTIVE_ACCOUNT_FETCH_CONCURRENCY)
      expect(pushCount).toBe(1)

      pending.splice(0).forEach((fn) => fn())
      await vi.waitFor(() => {
        expect(pending).toHaveLength(INACTIVE_ACCOUNT_FETCH_CONCURRENCY)
      })
      expect(peak).toBe(INACTIVE_ACCOUNT_FETCH_CONCURRENCY)
      expect(pushCount).toBe(1)

      pending.splice(0).forEach((fn) => fn())
      await run

      await vi.waitFor(() => {
        expect(pushCount).toBe(2)
      })
      const state = await service.getState()
      expect(state.inactiveClaudeAccounts).toHaveLength(6)
      expect(
        state.inactiveClaudeAccounts.every((a) => !a.isFetching && a.rateLimits?.status === 'ok')
      ).toBe(true)
    } finally {
      unsub()
      service.stop()
    }
  })
})
