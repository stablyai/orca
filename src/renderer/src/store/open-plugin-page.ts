import type { AppState } from './types'
import type { WorktreeNavHistoryPluginPageEntry } from './slices/ui/workspace-navigation-history'

/** The plugin page on screen: the Plugins view shows the current history entry's page, else its list. */
export function selectOpenPluginPage(
  state: Pick<AppState, 'activeView' | 'worktreeNavHistory' | 'worktreeNavHistoryIndex'>
): WorktreeNavHistoryPluginPageEntry | null {
  const entry = state.worktreeNavHistory[state.worktreeNavHistoryIndex]
  return state.activeView === 'plugins' && typeof entry === 'object' && entry.kind === 'plugin-page'
    ? entry
    : null
}
