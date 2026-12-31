import type { AppState } from '../../types'
import type { AppRailPreview } from './ui-slice-contract-contextual'
import type { appendHistoryEntry } from './workspace-navigation-history'

export function previewWorkspaceHistory(
  state: Pick<AppState, 'appRailPreview' | 'worktreeNavHistory'>,
  id: string,
  navigation: 'back' | 'forward' | typeof appendHistoryEntry,
  targetIndex?: number
): { appRailPreview?: AppRailPreview } {
  const preview = state.appRailPreview
  if (!preview) {
    return {}
  }
  // Only real workspace visits advance this stack. Preview pages cannot truncate its Forward entries.
  const { history, workspaceEntryAtCursor } = preview
  const current = preview.workspaceHistory ?? {
    worktreeNavHistory: history.worktreeNavHistory,
    worktreeNavHistoryIndex: workspaceEntryAtCursor
      ? history.worktreeNavHistory.lastIndexOf(
          workspaceEntryAtCursor,
          history.worktreeNavHistoryIndex
        )
      : -1
  }
  const { worktreeNavHistory: visits, worktreeNavHistoryIndex: cursor } = current
  // Opening a page copies the stack but preserves replay positions in its unchanged prefix.
  if (
    targetIndex !== undefined &&
    visits[targetIndex] === id &&
    visits.slice(0, targetIndex).every((entry, i) => entry === state.worktreeNavHistory[i])
  ) {
    const workspaceHistory = { worktreeNavHistory: visits, worktreeNavHistoryIndex: targetIndex }
    return { appRailPreview: { ...preview, workspaceHistory } }
  }
  if (visits[cursor] === id || (navigation === 'back' && cursor <= 0)) {
    return {}
  }
  if (typeof navigation === 'function') {
    const workspaceHistory = navigation(current, id)
    return workspaceHistory === current ? {} : { appRailPreview: { ...preview, workspaceHistory } }
  }
  const index =
    navigation === 'back' ? visits.lastIndexOf(id, cursor - 1) : visits.indexOf(id, cursor + 1)
  if (index < 0) {
    return {}
  }
  const workspaceHistory = { worktreeNavHistory: visits, worktreeNavHistoryIndex: index }
  return { appRailPreview: { ...preview, workspaceHistory } }
}
