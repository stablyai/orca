import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readAntigravityStatusLineUsage } from '../../../shared/agent-usage/rate-limits/antigravity-statusline-usage'
import type { AntigravityUsageSource } from '../../../shared/agent-usage/rate-limits/antigravity-usage-source'
import * as fetcher from '../providers/antigravity/antigravity-usage-fetcher'
import * as liveAcp from '../providers/antigravity/antigravity-live-acp-usage'
import { RateLimitService } from './rate-limit-service'

const NOW = Date.parse('2026-11-30T19:00:00Z')
const RESET_5H = new Date(NOW + 4 * 60 * 60_000).toISOString()
const RESET_WEEKLY = new Date(NOW + 6 * 24 * 60 * 60_000).toISOString()

describe('RateLimitService Antigravity usage sources', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => vi.useRealTimers())

  it('makes ZERO ACP/CLI fetcher calls in statusline-only mode and ingests passive status-line readings', async () => {
    const fetchSpy = vi.spyOn(fetcher, 'fetchAntigravityRateLimits')
    const liveSpy = vi.spyOn(liveAcp, 'fetchLiveAntigravityAcpRateLimits')
    const service = new RateLimitService()
    service.setAntigravityUsageSourceResolver(() => 'statusline')

    const statusLineReading = readAntigravityStatusLineUsage(
      {
        email: 'owner@example.com',
        quota: {
          'gemini-5h': { remaining_fraction: 0.75, reset_time: RESET_5H },
          'gemini-weekly': { remaining_fraction: 0.6, reset_time: RESET_WEEKLY }
        }
      },
      NOW
    )!
    service.ingestLiveAntigravityRateLimits(statusLineReading)

    const state = await service.getState()
    expect(state.antigravity?.status).toBe('ok')
    expect(state.antigravity?.session?.usedPercent).toBe(25)
    expect(state.antigravity?.weekly?.usedPercent).toBe(40)

    service.applyAntigravityUsageSourceChange('statusline')
    await service.refreshAntigravity()
    const afterSwitch = await service.getState()
    expect(afterSwitch.antigravity?.weekly?.usedPercent).toBe(40)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(liveSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
    liveSpy.mockRestore()
  })

  it('suppresses a disabled meter and discards an in-flight ACP result when policy disables it', async () => {
    class TestRateLimitService extends RateLimitService {
      fetchAntigravity(options?: { force?: boolean }): Promise<void> {
        return this.fetchAntigravityOnly(options)
      }
    }
    const service = new TestRateLimitService()
    let visible = false
    service.setProviderUsagePolicyResolver((provider, { hasPairedViewer }) =>
      provider === 'antigravity' && !visible && !hasPairedViewer ? 'disabled' : 'enabled'
    )

    const reading = readAntigravityStatusLineUsage(
      { quota: { 'gemini-5h': { remaining_fraction: 0.75, reset_time: RESET_5H } } },
      NOW
    )!
    const started = Promise.withResolvers<AbortSignal | undefined>()
    const result = Promise.withResolvers<typeof reading>()
    const liveSpy = vi
      .spyOn(liveAcp, 'fetchLiveAntigravityAcpRateLimits')
      .mockImplementation((options) => {
        started.resolve(options?.signal)
        return result.promise
      })

    try {
      service.ingestLiveAntigravityRateLimits(reading)
      await service.fetchAntigravity({ force: true })
      expect((await service.getState()).antigravity?.status).toBe('unavailable')
      expect(liveSpy).not.toHaveBeenCalled()

      visible = true
      service.reconcileProviderUsage({ triggerRefresh: false })
      const refresh = service.fetchAntigravity({ force: true })
      const signal = await started.promise
      visible = false
      service.reconcileProviderUsage({ triggerRefresh: false })
      expect(signal?.aborted).toBe(true)
      result.resolve(reading)
      await refresh
      expect((await service.getState()).antigravity?.status).toBe('unavailable')
    } finally {
      liveSpy.mockRestore()
    }
  })

  it('ignores status-line readings in acp-only mode and merges freshest readings in both mode', async () => {
    let mode: AntigravityUsageSource = 'acp'
    const service = new RateLimitService()
    service.setAntigravityUsageSourceResolver(() => mode)

    const liveReading = readAntigravityStatusLineUsage(
      {
        email: 'owner@example.com',
        quota: {
          'gemini-5h': { remaining_fraction: 0.5, reset_time: RESET_5H },
          'gemini-weekly': { remaining_fraction: 0.8, reset_time: RESET_WEEKLY }
        }
      },
      NOW
    )!
    service.ingestLiveAntigravityRateLimits(liveReading)
    expect((await service.getState()).antigravity).toBeNull()

    mode = 'both'
    service.ingestLiveAntigravityRateLimits(liveReading)
    const state = await service.getState()
    expect(state.antigravity?.session?.usedPercent).toBe(50)
    expect(state.antigravity?.weekly?.usedPercent).toBe(20)

    mode = 'acp'
    service.applyAntigravityUsageSourceChange('acp')
    expect((await service.getState()).antigravity).toBeNull()
  })
})
