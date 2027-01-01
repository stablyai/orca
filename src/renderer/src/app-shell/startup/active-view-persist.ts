import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import type { TopLevelView } from '#shared/ui-chrome/ui-chrome-types'
import { selectOpenPluginPage } from '@/store/open-plugin-page'
import type { AppState } from '@/store/types'

type ActiveViewState = Pick<
  AppState,
  'activeView' | 'previousViewBeforePlugins' | 'worktreeNavHistory' | 'worktreeNavHistoryIndex'
> & { appRailPreview?: { activeView: TopLevelView } | null }
type ActiveViewUnloadState = ActiveViewState & { persistedUIReady: boolean }

export function selectPersistedActiveView(state: ActiveViewState): TopLevelView {
  if (state.appRailPreview) {
    return state.appRailPreview.activeView
  }
  // History is not saved, so a plugin page would come back as the Plugins list.
  if (selectOpenPluginPage(state)) {
    return state.previousViewBeforePlugins === 'plugins'
      ? 'terminal'
      : state.previousViewBeforePlugins
  }
  return state.activeView
}

export function buildActiveViewUnloadPatch(
  state: ActiveViewUnloadState
): Partial<PersistedUIState> {
  // Startup unload must not replace the saved view with defaults before hydration, and secondary windows never overwrite main's view.
  return state.persistedUIReady && isMainWindow()
    ? { activeView: selectPersistedActiveView(state) }
    : {}
}
