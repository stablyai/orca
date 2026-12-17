import { createInitialUsageSnapshot } from './initial-usage-snapshot'
import { applyAccountUsageUpdates } from '../../../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'
import { isStatusBarUsageProvider } from '../../../../../shared/status-bar/status-bar-usage-format'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '../../../store/index'

export function registerRateLimitIpcBridge(unsubs: (() => void)[]): void {
  const initial = createInitialUsageSnapshot(
    () => window.api.rateLimits.get(),
    (snapshot) => appStoreActions.setRateLimitsFromPush(snapshot),
    () => stopWatching()
  )
  const unsubscribeUsage = window.api.rateLimits.onUsageUpdate?.((updates) => {
    initial.remember(updates)
    const store = useAppStore.getState()
    appStoreActions.setRateLimitsFromPush(applyAccountUsageUpdates(store.rateLimits, updates))
  })
  unsubs.push(() => {
    initial.finish()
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
    void initial.setDemand(
      isPairedWebClientWindow() ||
        activeView === 'settings' ||
        Boolean(
          settings?.claudeManagedAccounts?.length || settings?.codexManagedAccounts?.length
        ) ||
        (persistedUIReady &&
          !contextualToursOnboardingVisible &&
          statusBarVisible &&
          statusBarItems.some(isStatusBarUsageProvider))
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
  unsubs.push(window.api.rateLimits.onUpdate(initial.push))
  readInitialUsage()

  const unsubscribeWorkspaceSpaceProgress = window.api.workspaceSpace?.onProgress?.((progress) => {
    appStoreActions.applyWorkspaceSpaceProgress(progress)
  })
  if (unsubscribeWorkspaceSpaceProgress) {
    unsubs.push(unsubscribeWorkspaceSpaceProgress)
  }
}
