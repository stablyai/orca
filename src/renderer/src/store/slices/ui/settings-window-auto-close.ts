import type { StoreApi } from 'zustand'
import type { AppState } from '../../types'
import { leaveSettingsThen } from '../../../components/settings/page/settings-leave-guard'

let opens = 0

/** Counts Settings opens, so a request can tell the visit it started in from a later one. */
export function settingsWindowOpenCount(): number {
  return opens
}

/** Switching the view or workspace behind floating Settings leaves it after its discard check; Cancel keeps it open. */
export function installSettingsWindowAutoClose(store: StoreApi<AppState>): () => void {
  let visit = 0
  return store.subscribe((state, prev) => {
    if (state.settingsWindowOpen && !prev.settingsWindowOpen) {
      opens += 1
    }
    if (
      state.settingsWindowOpen !== prev.settingsWindowOpen ||
      state.settingsWindowMaximized !== prev.settingsWindowMaximized
    ) {
      visit += 1
      return
    }
    // Maximized Settings is the view itself; the store's view policy closes it atomically.
    if (!state.settingsWindowOpen || state.settingsWindowMaximized) {
      return
    }
    if (state.activeView === prev.activeView && state.activeWorktreeId === prev.activeWorktreeId) {
      return
    }
    const requestedIn = visit
    // Deferred so the close never writes inside another listener's notification.
    queueMicrotask(() => {
      // A reopen or maximize in between started another visit this request must not close.
      if (visit !== requestedIn) {
        return
      }
      void leaveSettingsThen(
        () => visit === requestedIn && store.getState().settingsWindowOpen,
        () => store.getState().closeSettingsPage()
      )
    })
  })
}
