import {
  allowBackgroundUpdatesAndRules,
  type PrivacyPolicySettings
} from '../../../shared/privacy/privacy-policy'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaAccountService } from '../orca-account-service'
import {
  getActivePolicyRefreshState,
  onTeamCapabilitiesInvalidated
} from './active-team-capabilities'

const FIRST_REFRESH_MS = 15_000
const TEAM_REFRESH_INTERVAL_MS = 15 * 60_000
const DISCOVERY_INTERVAL_MS = 60 * 60_000

export function allowCloudPolicyRefresh(
  settings: PrivacyPolicySettings,
  state = getActivePolicyRefreshState()
): boolean {
  return allowBackgroundUpdatesAndRules(settings) || state === 'governed'
}

export function scheduleTeamPolicyRefresh(
  account: Pick<OrcaAccountService, 'refreshAuth'>,
  store?: Pick<RuntimeStore, 'getSettings' | 'onSettingsChanged'>
): () => void {
  let stopped = false
  let refreshing = false
  let hasRefreshed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let scheduledDelay: number | undefined
  const allowedState = () => {
    const state = getActivePolicyRefreshState()
    return state && allowCloudPolicyRefresh(store?.getSettings(), state) ? state : undefined
  }
  const schedule = (): void => {
    const state = allowedState()
    const delay =
      !state || stopped
        ? undefined
        : !hasRefreshed && state !== 'personal'
          ? FIRST_REFRESH_MS
          : state === 'governed'
            ? TEAM_REFRESH_INTERVAL_MS
            : DISCOVERY_INTERVAL_MS
    if (timer && scheduledDelay !== delay) {
      clearTimeout(timer)
      timer = undefined
    }
    if (delay !== undefined && !refreshing && !timer) {
      scheduledDelay = delay
      timer = setTimeout(run, delay)
      timer.unref?.()
    }
  }
  const refresh = async (): Promise<void> => {
    refreshing = true
    try {
      if (!stopped && allowedState()) {
        hasRefreshed = true
        await account.refreshAuth({ notifyUnchanged: false })
      }
    } finally {
      refreshing = false
      schedule()
    }
  }
  const run = (): void => {
    timer = undefined
    void refresh().catch((error) => console.warn('[orca-account] Team refresh failed:', error))
  }
  const unsubscribe = onTeamCapabilitiesInvalidated(schedule)
  const unsubscribeSettings = store?.onSettingsChanged?.((updates) => {
    if ('privacyModeEnabled' in updates) {
      schedule()
    }
  })
  schedule()
  return () => {
    stopped = true
    unsubscribe()
    unsubscribeSettings?.()
    clearTimeout(timer)
  }
}
