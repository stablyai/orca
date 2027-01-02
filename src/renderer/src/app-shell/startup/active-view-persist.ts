import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import type { TopLevelView } from '#shared/ui-chrome/ui-chrome-types'
import type { AppState } from '@/store/types'
import { viewBehindPluginPage } from '@/store/view-behind-plugin-page'

type ActiveViewState = Pick<
  AppState,
  'activeView' | 'previousViewBeforePlugins' | 'worktreeNavHistory' | 'worktreeNavHistoryIndex'
> &
  Partial<Pick<AppState, 'appRailPreview'>>
type ActiveViewUnloadState = ActiveViewState & { persistedUIReady: boolean }

export function selectPersistedActiveView(state: ActiveViewState): TopLevelView {
  const preview = state.appRailPreview
  const shown = preview
    ? {
        activeView: preview.activeView,
        previousViewBeforePlugins: preview.page.previousViewBeforePlugins,
        ...preview.history
      }
    : state
  // History is not saved, so a plugin page would come back as the Plugins list.
  return viewBehindPluginPage(shown) ?? shown.activeView
}

export function buildActiveViewUnloadPatch(
  state: ActiveViewUnloadState
): Partial<PersistedUIState> {
  // Startup unload must not replace the saved view with defaults before hydration, and secondary windows never overwrite main's view.
  return state.persistedUIReady && isMainWindow()
    ? { activeView: selectPersistedActiveView(state) }
    : {}
}
