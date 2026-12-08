import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { DEFAULT_STATUS_BAR_ITEMS } from '../../../shared/status-bar/status-bar-defaults'
import { resolveProviderUsagePolicy } from '../../providers/accounts/provider-usage-policy'
import { readCursorAuthSession } from '../providers/cursor/cursor-auth'
import { fetchCursorRateLimits } from '../providers/cursor/cursor-fetcher'
import { RateLimitService } from './rate-limit-service'

vi.mock('../providers/cursor/cursor-auth', () => ({
  readCursorAuthSession: vi.fn()
}))
vi.mock('../providers/cursor/cursor-fetcher', () => ({
  fetchCursorRateLimits: vi.fn()
}))
vi.mock('../providers/kimi/kimi-fetcher', () => ({
  fetchKimiRateLimits: vi.fn(async () => ({
    provider: 'kimi' as const,
    session: null,
    weekly: null,
    updatedAt: 0,
    error: null,
    status: 'unavailable' as const
  }))
}))

const okCursor = (): ProviderRateLimits => ({
  provider: 'cursor',
  session: { usedPercent: 42, windowMinutes: 300, resetsAt: null, resetDescription: null },
  weekly: null,
  updatedAt: Date.now(),
  error: null,
  status: 'ok'
})

describe('Cursor usage opt-in gating', () => {
  beforeEach(() => {
    vi.mocked(readCursorAuthSession)
      .mockReset()
      .mockResolvedValue({
        status: 'ok',
        session: {
          source: 'cli',
          token: { raw: 'jwt', subject: 'user_1', expiresAtMs: null },
          email: null,
          displayName: null,
          membershipType: null,
          subscriptionStatus: null
        }
      })
    vi.mocked(fetchCursorRateLimits).mockReset().mockResolvedValue(okCursor())
  })

  it('stays off by default for policy, full refresh, and forced refreshCursor, and clears when turned off', async () => {
    let cursorUsageEnabled = false
    const service = new RateLimitService()
    service.setCursorUsageEnabledResolver(() => cursorUsageEnabled)
    service.setProviderUsagePolicyResolver((provider, context) =>
      provider === 'cursor'
        ? resolveProviderUsagePolicy(
            'cursor',
            {
              disabledTuiAgents: [],
              claudeManagedAccounts: [],
              codexManagedAccounts: [],
              cursorUsageEnabled
            },
            { statusBarVisible: true, statusBarItems: [...DEFAULT_STATUS_BAR_ITEMS] },
            context
          )
        : 'disabled'
    )

    try {
      expect(
        resolveProviderUsagePolicy(
          'cursor',
          { disabledTuiAgents: [], claudeManagedAccounts: [], codexManagedAccounts: [] },
          { statusBarVisible: true, statusBarItems: [...DEFAULT_STATUS_BAR_ITEMS] },
          { hasPairedViewer: false }
        )
      ).toBe('disabled')

      await service.refresh()
      expect(readCursorAuthSession).not.toHaveBeenCalled()
      expect(fetchCursorRateLimits).not.toHaveBeenCalled()
      expect((await service.getState()).cursor?.status).toBe('unavailable')

      await service.refreshCursor()
      expect(readCursorAuthSession).not.toHaveBeenCalled()
      expect(fetchCursorRateLimits).not.toHaveBeenCalled()

      cursorUsageEnabled = true
      service.reconcileProviderUsage({ triggerRefresh: false })
      const enabledState = await service.refreshCursor()
      expect(fetchCursorRateLimits).toHaveBeenCalledTimes(1)
      expect(enabledState.cursor?.session?.usedPercent).toBe(42)
      expect(enabledState.cursorAuthConfigured).toBe(true)

      cursorUsageEnabled = false
      service.discardCursorUsage()
      service.reconcileProviderUsage({ triggerRefresh: false })
      const disabledState = await service.getState()
      expect(disabledState.cursor?.status).toBe('unavailable')
      expect(disabledState.cursorAuthConfigured).toBe(false)
    } finally {
      service.stop()
    }
  })

  it('aborts an in-flight forced refreshCursor and clears state when discardCursorUsage is called', async () => {
    let cursorUsageEnabled = true
    const service = new RateLimitService()
    service.setCursorUsageEnabledResolver(() => cursorUsageEnabled)
    // Simulate Cursor CLI disabled + status bar hidden (policy already disabled).
    service.setProviderUsagePolicyResolver(() => 'disabled')

    let capturedSignal: AbortSignal | undefined
    const pendingFetch = Promise.withResolvers<ProviderRateLimits>()
    vi.mocked(fetchCursorRateLimits).mockImplementationOnce((options) => {
      capturedSignal = options?.signal
      return pendingFetch.promise
    })

    try {
      const refreshPromise = service.refreshCursor()
      await vi.waitFor(() => {
        expect(capturedSignal).toBeDefined()
      })
      expect(capturedSignal?.aborted).toBe(false)

      cursorUsageEnabled = false
      service.discardCursorUsage()
      expect(capturedSignal?.aborted).toBe(true)

      pendingFetch.resolve(okCursor())
      await refreshPromise
      const settled = await service.getState()
      expect(settled.cursor?.status).toBe('unavailable')
      expect(settled.cursorAuthConfigured).toBe(false)
    } finally {
      service.stop()
    }
  })
})
