import type { AppState } from '../../types'
import { linkRecordWrite } from '../../record-transitions/keyed-record-transitions'
import { workspaceEditorFiles } from '../editor/tabs/workspace-editor-files'
import { hasSplitLandingGroup } from './split-landing-groups'

// Last user-close lands on welcome; failed-create cleanup preserves selection.
type LandingState = Pick<
  AppState,
  | 'activeWorktreeId'
  | 'unifiedTabsByWorktree'
  | 'tabsByWorktree'
  | 'browserTabsByWorktree'
  | 'openFiles'
  | 'activeTabIdByWorktree'
  | 'activeBrowserTabIdByWorktree'
  | 'activeFileIdByWorktree'
  | 'activeTabTypeByWorktree'
  | 'groupsByWorktree'
  | 'splitLandingGroupIds'
>

export function landsOnEmptiedWorktree(
  current: LandingState,
  worktreeId: string,
  remainingTabs: number
): boolean {
  return (
    current.activeWorktreeId === worktreeId &&
    remainingTabs === 0 &&
    (current.tabsByWorktree[worktreeId] ?? []).length === 0 &&
    (current.browserTabsByWorktree[worktreeId] ?? []).length === 0 &&
    workspaceEditorFiles(current.openFiles, current.unifiedTabsByWorktree[worktreeId]).length ===
      0 &&
    !hasSplitLandingGroup(current, worktreeId)
  )
}

export function emptiedWorktreeLandingPatch(current: LandingState, worktreeId: string) {
  return {
    activeWorktreeId: null,
    activeWorkspaceKey: null,
    activeWorkspaceExecutionHostId: null,
    activeTabId: null,
    activeBrowserTabId: null,
    activeFileId: null,
    activeTabType: 'terminal' as const,
    activeTabIdByWorktree: linkRecordWrite(
      { ...current.activeTabIdByWorktree, [worktreeId]: null },
      current.activeTabIdByWorktree,
      [worktreeId]
    ),
    activeBrowserTabIdByWorktree: linkRecordWrite(
      { ...current.activeBrowserTabIdByWorktree, [worktreeId]: null },
      current.activeBrowserTabIdByWorktree,
      [worktreeId]
    ),
    activeFileIdByWorktree: linkRecordWrite(
      { ...current.activeFileIdByWorktree, [worktreeId]: null },
      current.activeFileIdByWorktree,
      [worktreeId]
    ),
    activeTabTypeByWorktree: linkRecordWrite(
      { ...current.activeTabTypeByWorktree, [worktreeId]: 'terminal' as const },
      current.activeTabTypeByWorktree,
      [worktreeId]
    )
  }
}

type LandingSet = (update: (state: AppState) => Partial<AppState>) => void

/** After main's frame dropped a closed tab: lands when that emptied the active worktree. */
export function landOnEmptiedWorktree(
  set: LandingSet,
  get: () => AppState,
  worktreeId: string
): boolean {
  const state = get()
  if (
    !landsOnEmptiedWorktree(
      state,
      worktreeId,
      (state.unifiedTabsByWorktree[worktreeId] ?? []).length
    )
  ) {
    return false
  }
  set((current) => emptiedWorktreeLandingPatch(current, worktreeId))
  return true
}
