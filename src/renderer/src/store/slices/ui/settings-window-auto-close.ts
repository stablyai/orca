import type { StoreApi } from 'zustand'
import type { AppState } from '../../types'
import { leaveSettingsThen } from '../../../components/settings/page/settings-leave-guard'

/** Switching the view or workspace behind floating Settings leaves it after its discard check; Cancel keeps it open. */
export function installSettingsWindowAutoClose(store: StoreApi<AppState>): () => void {
  return store.subscribe((state, prev) => {
    // Maximized Settings is the view itself; the store's view policy closes it atomically.
    if (
      !state.settingsWindowOpen ||
      !prev.settingsWindowOpen ||
      state.settingsWindowMaximized ||
      prev.settingsWindowMaximized
    ) {
      return
    }
    if (state.activeView === prev.activeView && state.activeWorktreeId === prev.activeWorktreeId) {
      return
    }
    // Deferred so the close never writes inside another listener's notification.
    queueMicrotask(() => {
      void leaveSettingsThen(
        () => store.getState().settingsWindowOpen,
        () => store.getState().closeSettingsPage()
      )
    })
  })
}
