import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { resolveProviderUsagePolicy } from './provider-usage-policy'

export type ProviderAccountStatusBarVisibilitySource = {
  /** True while any live desktop window shows a status bar, given main's persisted setting. */
  isAnyVisible: (mainStatusBarVisible: boolean) => boolean
  /** Subscribe to secondary window lifecycle or per-window statusBarVisible changes. */
  onChanged: (listener: () => void) => () => void
}

/** Keep rate-limit provider usage policy synced with main UI state and any live secondary windows. */
export function installStatusBarUsagePolicySync(
  store: Pick<Store, 'getSettings' | 'getUI' | 'onUIChanged'>,
  rateLimits: Pick<RateLimitService, 'setProviderUsagePolicyResolver' | 'reconcileProviderUsage'>,
  statusBarVisibility?: ProviderAccountStatusBarVisibilitySource
): () => void {
  // Cache the two status-bar fields so policy lookups never rebuild full persisted UI maps.
  const initialUI = store.getUI()
  let mainStatusBarVisible = initialUI?.statusBarVisible !== false
  const computeStatusBarVisible = (): boolean =>
    statusBarVisibility
      ? statusBarVisibility.isAnyVisible(mainStatusBarVisible)
      : mainStatusBarVisible
  let lastStatusBarVisible = computeStatusBarVisible()
  let lastStatusBarItems = initialUI?.statusBarItems
  rateLimits.setProviderUsagePolicyResolver((provider, context) =>
    resolveProviderUsagePolicy(
      provider,
      store.getSettings(),
      { statusBarVisible: lastStatusBarVisible, statusBarItems: lastStatusBarItems },
      context
    )
  )
  const reconcileStatusBarPolicy = (nextItems: typeof lastStatusBarItems): void => {
    const nextVisible = computeStatusBarVisible()
    const itemsChanged =
      nextItems !== lastStatusBarItems &&
      (nextItems?.length !== lastStatusBarItems?.length ||
        nextItems?.some((item, index) => item !== lastStatusBarItems?.[index]))
    if (nextVisible === lastStatusBarVisible && !itemsChanged) {
      return
    }
    lastStatusBarVisible = nextVisible
    lastStatusBarItems = nextItems
    rateLimits.reconcileProviderUsage()
  }
  const unsubscribeUI = store.onUIChanged((ui) => {
    mainStatusBarVisible = ui?.statusBarVisible !== false
    reconcileStatusBarPolicy(ui?.statusBarItems)
  })
  const unsubscribeVisibility = statusBarVisibility?.onChanged(() => {
    reconcileStatusBarPolicy(lastStatusBarItems)
  })
  return () => {
    unsubscribeUI()
    unsubscribeVisibility?.()
  }
}
