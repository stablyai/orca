import type { Store } from '../../persistence/loading-store/store'
import { refreshAfterCredentialChange } from '../../rate-limits/service/credential-change-rate-limit-refresh'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'

/** Rereads Perplexity usage when Settings points its CLI at another account home. */
export function installPerplexityHomeUsageSync(
  store: Pick<Store, 'getSettings' | 'onSettingsChanged'>,
  rateLimits: Pick<RateLimitService, 'refresh' | 'discardPerplexityUsage'>
): void {
  const readHome = (): string | undefined =>
    store.getSettings().agentDefaultEnv?.perplexity?.PPLX_HOME
  let home = readHome()
  store.onSettingsChanged(() => {
    const next = readHome()
    if (next === home) {
      return
    }
    home = next
    refreshAfterCredentialChange(
      rateLimits,
      (service) => service.discardPerplexityUsage(),
      '[perplexity] failed to refresh usage after its home changed:'
    )
  })
}
