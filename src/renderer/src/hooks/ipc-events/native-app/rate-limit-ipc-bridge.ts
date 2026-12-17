import {
  applyAccountUsageUpdates,
  setAccountUsageUpdate,
  type AccountUsageUpdate
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'
import { isStatusBarUsageProvider } from '../../../../../shared/status-bar/status-bar-usage-format'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '../../../store/index'

export function registerRateLimitIpcBridge(unsubs: (() => void)[]): void {
  let initialSnapshotPending = true
  let receivedPushBeforeInitialSnapshot = false
  const startupUpdates = new Map<string, AccountUsageUpdate>()
  unsubs.push(
    window.api.rateLimits.onUpdate((state) => {
      if (initialSnapshotPending) {
        receivedPushBeforeInitialSnapshot = true
        startupUpdates.clear()
      }
      appStoreActions.setRateLimitsFromPush(state)
    })
  )
  const unsubscribeUsage = window.api.rateLimits.onUsageUpdate?.((updates) => {
    if (initialSnapshotPending && !receivedPushBeforeInitialSnapshot) {
      for (const update of updates) {
        setAccountUsageUpdate(startupUpdates, update)
      }
    }
    const store = useAppStore.getState()
    appStoreActions.setRateLimitsFromPush(applyAccountUsageUpdates(store.rateLimits, updates))
  })
  let active = true
  unsubs.push(() => {
    active = false
    startupUpdates.clear()
    unsubscribeUsage?.()
  })
  // Listen for pushes immediately. A hidden usage surface need not start the local poller.
  const readInitialUsage = () => {
    const {
      activeView,
      persistedUIReady,
      contextualToursOnboardingVisible,
      statusBarVisible,
      statusBarItems,
      settings
    } = useAppStore.getState()
    if (
      !isPairedWebClientWindow() &&
      activeView !== 'settings' &&
      !settings?.claudeManagedAccounts?.length &&
      !settings?.codexManagedAccounts?.length &&
      (!persistedUIReady ||
        contextualToursOnboardingVisible ||
        !statusBarVisible ||
        !statusBarItems.some(isStatusBarUsageProvider))
    ) {
      return
    }
    stopWatching()
    // A full push owns the base; deltas can fill the startup read when it is the first base.
    void window.api.rateLimits.get().then(
      (state) => {
        initialSnapshotPending = false
        if (active && !receivedPushBeforeInitialSnapshot) {
          appStoreActions.setRateLimitsFromPush(
            applyAccountUsageUpdates(state, [...startupUpdates.values()])
          )
        }
        startupUpdates.clear()
      },
      () => {
        initialSnapshotPending = false
        startupUpdates.clear()
      }
    )
  }
  const stopWatching = subscribeAppStoreKeys(
    [
      'activeView',
      'persistedUIReady',
      'contextualToursOnboardingVisible',
      'statusBarVisible',
      'statusBarItems',
      'settings'
    ],
    readInitialUsage
  )
  unsubs.push(stopWatching)
  readInitialUsage()

  const unsubscribeWorkspaceSpaceProgress = window.api.workspaceSpace?.onProgress?.((progress) => {
    appStoreActions.applyWorkspaceSpaceProgress(progress)
  })
  if (unsubscribeWorkspaceSpaceProgress) {
    unsubs.push(unsubscribeWorkspaceSpaceProgress)
  }
}
