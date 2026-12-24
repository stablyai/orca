import { UsageReadingsStore } from '../../rate-limits/readings/usage-readings-store'
import { join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { UsageHistoryRecorder } from '../../rate-limits/usage-history/usage-history-recorder'
import { UsageLastGoodStore } from '../../rate-limits/usage-last-good/usage-last-good-store'
import { RateLimitService } from '../../rate-limits/service/rate-limit-service'

export function createRateLimitService(readingsFilePath?: string): RateLimitService {
  const rateLimits = new RateLimitService()
  if (readingsFilePath) {
    rateLimits.setReadingsStore(new UsageReadingsStore(readingsFilePath))
  }

  rateLimits.setUsageHistoryRecorder(
    new UsageHistoryRecorder(
      hasAppEnvironment()
        ? join(getAppEnvironment().getPath('userData'), 'orca-usage-window-history.json')
        : null
    )
  )
  return rateLimits
}

export function restoreLastGoodUsage(rateLimits: RateLimitService): void {
  void rateLimits.setUsageLastGoodStore(
    new UsageLastGoodStore(
      hasAppEnvironment()
        ? join(getAppEnvironment().getPath('userData'), 'orca-usage-last-good.json')
        : null
    )
  )
}

export function attachDeepSeekUsage(rateLimits: RateLimitService): void {
  rateLimits.setDeepSeekConfigResolver(async () => {
    const { readDeepSeekApiKey } = await import('../../deepseek/deepseek-api-key-store')
    const resolved = await readDeepSeekApiKey()
    return { apiKey: resolved.apiKey ?? '', source: resolved.source }
  })
}
