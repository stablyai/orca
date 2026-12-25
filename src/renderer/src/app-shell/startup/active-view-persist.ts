import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import type { TopLevelView } from '../../../../shared/ui-chrome/ui-chrome-types'

type ActiveViewUnloadState = {
  appRailPreview?: { activeView: TopLevelView } | null
  activeView: TopLevelView
  persistedUIReady: boolean
}

export function selectPersistedActiveView(
  state: Pick<ActiveViewUnloadState, 'activeView' | 'appRailPreview'>
): TopLevelView {
  return state.appRailPreview?.activeView ?? state.activeView
}

export function buildActiveViewUnloadPatch(
  state: ActiveViewUnloadState
): Partial<PersistedUIState> {
  // Startup unload must not replace the saved view with defaults before hydration, and secondary windows never overwrite main's view.
  return state.persistedUIReady && isMainWindow()
    ? { activeView: selectPersistedActiveView(state) }
    : {}
}
