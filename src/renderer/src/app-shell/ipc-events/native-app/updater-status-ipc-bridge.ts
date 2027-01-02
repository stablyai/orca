import { useAppStore } from '@/store/index'

export function registerUpdaterStatusIpcBridge(unsubs: (() => void)[]): void {
  // A push is newer than the snapshot asked for before it.
  let snapshotStale = false
  unsubs.push(
    window.api.updater.onStatus((status) => {
      snapshotStale = true
      useAppStore.getState().setUpdateStatus(status)
    }),
    () => {
      snapshotStale = true
    }
  )
  void window.api.updater.getStatus().then((status) => {
    if (!snapshotStale) {
      useAppStore.getState().setUpdateStatus(status)
    }
  })
  unsubs.push(
    window.api.updater.onClearDismissal(() => {
      useAppStore.getState().clearDismissedUpdateVersion()
    })
  )
}
