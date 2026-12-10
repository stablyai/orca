import type { StoreApi } from 'zustand'
import type { AppState } from '../../types'
import { leaveSettingsThen } from '../../../components/settings/page/settings-leave-guard'

/** Navigating to another view or workspace leaves Settings after its discard check; Cancel keeps it open. */
export function installSettingsWindowAutoClose(store: StoreApi<AppState>): () => void {
  return store.subscribe((state, prev) => {
    if (!state.settingsWindowOpen || !prev.settingsWindowOpen) {
      return
    }
    // Maximize and restore move activeView to and from 'settings' themselves.
    if (state.settingsWindowMaximized !== prev.settingsWindowMaximized) {
      return
    }
    let viewChanged = state.activeView !== prev.activeView
    if (state.settingsWindowMaximized) {
      viewChanged = false
      if (state.activeView !== 'settings') {
        // Maximized Settings stays on screen until approved; closing then lands on the requested view.
        store.setState({ previousViewBeforeSettings: state.activeView, activeView: 'settings' })
        viewChanged = true
      }
    }
    if (viewChanged || state.activeWorktreeId !== prev.activeWorktreeId) {
      void leaveSettingsThen(
        () => store.getState().settingsWindowOpen,
        () => store.getState().closeSettingsPage()
      )
    }
  })
}
