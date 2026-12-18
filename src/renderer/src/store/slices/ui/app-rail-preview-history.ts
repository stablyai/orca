import type { AppState } from '../../types'
import type { AppRailPreview } from './ui-slice-contract-contextual'
import type { appendHistoryEntry } from './workspace-navigation-history'

export function previewWorkspaceHistory(
  state: Pick<AppState, 'appRailPreview' | 'worktreeNavHistory'>,
  visit: string,
  navigation: 'back' | 'forward' | typeof appendHistoryEntry,
  targetIndex?: number
): { appRailPreview?: AppRailPreview } {
  const preview = state.appRailPreview
  if (!preview) {
    return {}
  }
  // Only real workspace visits advance this stack. Preview pages cannot truncate its Forward entries.
  const { history, workspaceVisitAtCursor } = preview
  const current = preview.workspaceHistory ?? {
    worktreeNavHistory: history.worktreeNavHistory,
    worktreeNavHistoryIndex: workspaceVisitAtCursor
      ? history.worktreeNavHistory.lastIndexOf(
          workspaceVisitAtCursor,
          history.worktreeNavHistoryIndex
        )
      : -1
  }
  const { worktreeNavHistory: visits, worktreeNavHistoryIndex: cursor } = current
  // Opening a page copies the stack but preserves replay positions in its unchanged prefix.
  if (
    targetIndex !== undefined &&
    visits[targetIndex] === visit &&
    visits.slice(0, targetIndex).every((entry, i) => entry === state.worktreeNavHistory[i])
  ) {
    const workspaceHistory = { worktreeNavHistory: visits, worktreeNavHistoryIndex: targetIndex }
    return { appRailPreview: { ...preview, workspaceHistory } }
  }
  if (visits[cursor] === visit || (navigation === 'back' && cursor <= 0)) {
    return {}
  }
  if (typeof navigation === 'function') {
    const workspaceHistory = navigation(current, visit)
    return workspaceHistory === current ? {} : { appRailPreview: { ...preview, workspaceHistory } }
  }
  const index =
    navigation === 'back'
      ? visits.lastIndexOf(visit, cursor - 1)
      : visits.indexOf(visit, cursor + 1)
  if (index < 0) {
    return {}
  }
  const workspaceHistory = { worktreeNavHistory: visits, worktreeNavHistoryIndex: index }
  return { appRailPreview: { ...preview, workspaceHistory } }
}
