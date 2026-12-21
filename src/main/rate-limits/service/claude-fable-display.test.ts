import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { withClaudeAcquisitionUsage } from '../../claude/structured/lifecycle/claude-structured-acquisition-frames'
import { RateLimitService } from './rate-limit-service'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

class Usage extends RateLimitService {
  display() {
    return this.publishedClaude()
  }
  settle(fresh: ProviderRateLimits) {
    this.state.claude = this.resolveClaudeFetchApply(fresh, this.state.claude)
  }
}

it('shows a Fable refusal without changing shared usage or clearing it with an older fetch', async () => {
  vi.useFakeTimers()
  const service = new Usage()
  try {
    const home = resolve('fixture')
    const account = { accountId: 'demo', runtime: 'host' as const, wslDistro: null }
    let credentialRevision = 1
    service.setAccountUsageDeltasEnabled(() => true)
    service.setClaudeOAuthUsageEnabledResolver(() => false)
    service.setLiveUsageAccountResolver(() => ({
      account,
      selectedOnHost: true,
      credentialRevision
    }))
    const updates: ProviderRateLimits[] = []
    service.onUsageChange((batch) => updates.push(...batch.map((entry) => entry.rateLimits)))
    type Args = Parameters<typeof withClaudeAcquisitionUsage>
    const { reportUsage } = withClaudeAcquisitionUsage(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the usage binding reads only the session ID and launch location.
      {
        identity: { sessionId: 'chat' },
        launch: { location: { executionHostId: 'local', wslDistro: null } }
      } as Args[0],
      service.bindClaudeRateLimits.bind(service),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this launch never spawns and supplies the managed recipe and provider session ID.
      {
        accountRecipe: { route: 'managed', home, accountId: 'demo' },
        providerSessionId: 'fixture'
      } as Args[2]
    )
    reportUsage!({
      type: 'rate_limit_event',
      rate_limit_info: { rateLimitType: 'seven_day', utilization: 0.62 }
    })
    await vi.advanceTimersByTimeAsync(0)
    const baseline = service.usageReading('claude')!
    const revision = service.cachedUsageRevision()
    const reset = Date.now() + 3600000
    const rejection = {
      type: 'assistant',
      api_error: 'usage_limit_reached',
      error: 'rate_limit',
      api_error_params: {
        rate_limit_info: {
          rateLimitType: 'seven_day_overage_included',
          status: 'rejected',
          resetsAt: reset / 1000
        }
      }
    }
    reportUsage!({ ...rejection, parent_tool_use_id: 'child' })
    expect(service.display()?.fableLimitResetAt).toBeUndefined()
    reportUsage!(rejection)
    await vi.advanceTimersByTimeAsync(1)
    expect(updates.at(-1)).toMatchObject({ weekly: { usedPercent: 62 }, fableLimitResetAt: reset })
    const startedAt = Date.now()
    await vi.advanceTimersByTimeAsync(1)
    reportUsage!(rejection)
    await vi.advanceTimersByTimeAsync(1)
    expect(updates).toHaveLength(2)
    expect(service.usageReading('claude')).toBe(baseline)
    expect(service.cachedUsageRevision()).toBe(revision)
    service.settle(baseline)
    expect(service.display()?.fableLimitResetAt).toBe(reset)
    credentialRevision++
    expect(service.display()?.fableLimitResetAt).toBeUndefined()
    credentialRevision--
    service.setClaudeOAuthUsageEnabledResolver(() => true)
    service.settle({ ...baseline, fableWeekly: null })
    expect(service.display()?.fableLimitResetAt).toBe(reset)
    const numeric = { ...baseline, fableWeekly: baseline.weekly, fableUsageRequestedAt: startedAt }
    service.settle(numeric)
    expect(service.display()?.fableLimitResetAt).toBe(reset)
    service.settle({ ...numeric, fableUsageRequestedAt: Date.now() })
    expect(service.display()?.fableLimitResetAt).toBeUndefined()
    reportUsage!(rejection)
    expect(service.display()?.fableLimitResetAt).toBe(reset)
    vi.setSystemTime(reset)
    expect(service.display()?.fableLimitResetAt).toBeUndefined()
  } finally {
    service.stop()
    vi.useRealTimers()
  }
})
