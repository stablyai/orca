import { selectOpenPluginPage } from './open-plugin-page'
import { viewOfHistoryEntry } from './slices/ui/workspace-navigation-history'
import type { AppState } from './types'

/** The view to come back to instead of the plugin page on screen; null when none is open. */
export function viewBehindPluginPage(
  state: Pick<
    AppState,
    'activeView' | 'previousViewBeforePlugins' | 'worktreeNavHistory' | 'worktreeNavHistoryIndex'
  >
): AppState['activeView'] | null {
  if (!selectOpenPluginPage(state)) {
    return null
  }
  const behind = state.worktreeNavHistory
    .slice(0, state.worktreeNavHistoryIndex)
    .map(viewOfHistoryEntry)
    .findLast((view) => view !== 'plugins')
  return behind ?? state.previousViewBeforePlugins
}
