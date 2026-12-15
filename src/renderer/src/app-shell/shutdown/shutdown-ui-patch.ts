import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import type { TopLevelView } from '../../../../shared/ui-chrome/ui-chrome-types'

type UiUnloadState = {
  activeView: TopLevelView
  groupProjectsByHost: boolean
  persistedUIReady: boolean
}

export function buildUiUnloadPatch(state: UiUnloadState): Partial<PersistedUIState> {
  // Only the hydrated main window may checkpoint its UI preferences.
  return state.persistedUIReady && isMainWindow()
    ? { activeView: state.activeView, groupProjectsByHost: state.groupProjectsByHost }
    : {}
}
