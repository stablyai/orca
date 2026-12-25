import {
  applyAccountUsageUpdates,
  setAccountUsageUpdate,
  type AccountUsageUpdate
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'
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
      useAppStore.getState().setRateLimitsFromPush(state)
    })
  )
  const unsubscribeUsage = window.api.rateLimits.onUsageUpdate?.((updates) => {
    if (initialSnapshotPending && !receivedPushBeforeInitialSnapshot) {
      for (const update of updates) {
        setAccountUsageUpdate(startupUpdates, update)
      }
    }
    const store = useAppStore.getState()
    store.setRateLimitsFromPush(applyAccountUsageUpdates(store.rateLimits, updates))
  })
  let active = true
  unsubs.push(() => {
    active = false
    startupUpdates.clear()
    unsubscribeUsage?.()
  })
  // A full push owns the base; deltas can fill the startup read when it is the first base.
  void window.api.rateLimits.get().then(
    (state) => {
      initialSnapshotPending = false
      if (active && !receivedPushBeforeInitialSnapshot) {
        useAppStore
          .getState()
          .setRateLimitsFromPush(applyAccountUsageUpdates(state, [...startupUpdates.values()]))
      }
      startupUpdates.clear()
    },
    () => {
      initialSnapshotPending = false
      startupUpdates.clear()
    }
  )

  const unsubscribeWorkspaceSpaceProgress = window.api.workspaceSpace?.onProgress?.((progress) => {
    useAppStore.getState().applyWorkspaceSpaceProgress(progress)
  })
  if (unsubscribeWorkspaceSpaceProgress) {
    unsubs.push(unsubscribeWorkspaceSpaceProgress)
  }
}
