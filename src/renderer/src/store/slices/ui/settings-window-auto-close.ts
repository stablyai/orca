import type { StoreApi } from 'zustand'
import type { AppState } from '../../types'
import { leaveSettingsThen } from '../../../components/settings/page/settings-leave-guard'

/** Navigating to another view or workspace leaves Settings after its discard check; Cancel keeps it open. */
export function installSettingsWindowAutoClose(store: StoreApi<AppState>): () => void {
  return store.subscribe((state, prev) => {
    if (
      state.settingsWindowOpen &&
      prev.settingsWindowOpen &&
      (state.activeView !== prev.activeView || state.activeWorktreeId !== prev.activeWorktreeId)
    ) {
      void leaveSettingsThen(
        () => store.getState().settingsWindowOpen,
        () => store.setState({ settingsWindowOpen: false })
      )
    }
  })
}
