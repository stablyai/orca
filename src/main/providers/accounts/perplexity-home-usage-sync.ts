import type { Store } from '../../persistence/loading-store/store'
import { refreshAfterCredentialChange } from '../../rate-limits/service/credential-change-rate-limit-refresh'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'

/** Rereads Perplexity usage when Settings points its CLI at another account: a new home, or a new
 *  Command, whose wrapper can choose one. */
export function installPerplexityHomeUsageSync(
  store: Pick<Store, 'getSettings' | 'onSettingsChanged'>,
  rateLimits: Pick<RateLimitService, 'refresh' | 'discardPerplexityUsage'>
): void {
  const readAccount = (): string => {
    const settings = store.getSettings()
    return JSON.stringify([
      settings.agentDefaultEnv?.perplexity?.PPLX_HOME,
      settings.agentCmdOverrides?.perplexity?.trim()
    ])
  }
  let account = readAccount()
  store.onSettingsChanged(() => {
    const next = readAccount()
    if (next === account) {
      return
    }
    account = next
    refreshAfterCredentialChange(
      rateLimits,
      (service) => service.discardPerplexityUsage(),
      '[perplexity] failed to refresh usage after its home or command changed:'
    )
  })
}
