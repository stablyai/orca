import { resolveLocalAccountUsageTarget } from '../../../shared/agent-accounts/local-account-runtime'
import { createAntigravityAccountUsageRecorder } from '../../rate-limits/providers/antigravity/antigravity-account-usage'
import { hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  antigravityUsageReadsAcp,
  antigravityUsageReadsStatusLine,
  normalizeAntigravityUsageSource
} from '../../../shared/agent-usage/rate-limits/antigravity-usage-source'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { setAntigravityStatusLineListener } from './antigravity-statusline-feed'
import { syncAntigravityStatusLine } from './antigravity-statusline-install'

function applyStatusLineInstall(settings: GlobalSettings, label: string): void {
  if (!hasAppEnvironment()) {
    return
  }
  try {
    const source = normalizeAntigravityUsageSource(settings.antigravityUsageSource)
    syncAntigravityStatusLine(
      settings.agentStatusHooksEnabled !== false && antigravityUsageReadsStatusLine(source)
    )
  } catch (error) {
    console.warn(`[antigravity] Failed to sync status-line feed ${label}:`, error)
  }
}

export function attachAntigravityUsageSource(
  store: Store,
  rateLimits: RateLimitService
): (updates: Partial<GlobalSettings>, settings: GlobalSettings) => void {
  rateLimits.setAntigravityFetchTarget(resolveLocalAccountUsageTarget(store.getSettings()))
  rateLimits.setAntigravityAccountUsageRecorder(createAntigravityAccountUsageRecorder())
  rateLimits.setAntigravityUsageSourceResolver(() =>
    normalizeAntigravityUsageSource(store.getSettings().antigravityUsageSource)
  )
  setAntigravityStatusLineListener((reading) => {
    rateLimits.ingestLiveAntigravityRateLimits(reading)
  })
  applyStatusLineInstall(store.getSettings(), 'on startup')
  return (updates, settings) => {
    if (!('antigravityUsageSource' in updates) && !('agentStatusHooksEnabled' in updates)) {
      return
    }
    const nextSource = normalizeAntigravityUsageSource(settings.antigravityUsageSource)
    applyStatusLineInstall(settings, 'after settings change')
    if ('antigravityUsageSource' in updates) {
      rateLimits.applyAntigravityUsageSourceChange(nextSource)
      if (antigravityUsageReadsAcp(nextSource)) {
        void rateLimits.refresh().catch((error: unknown) => {
          console.warn(
            '[rate-limits] Failed to refresh Antigravity usage after source change:',
            error
          )
        })
      }
    }
  }
}
