import type { AppState } from '../../types'
import { workspaceEditorFiles } from '../editor/tabs/workspace-editor-files'
import { hasSplitLandingGroup } from './split-landing-groups'
import {
  gridViewStore,
  handOverEmptiedGridCell,
  shownGridColumns
} from '@/lib/workspace/grid-view/grid-view-core-store'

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
    // A grid cell stays on screen, empty; the close reaction then makes a neighbour cell active.
    !shownGridColumns(gridViewStore.getState(), worktreeId) &&
    emptiedActiveWorktree(current, worktreeId, remainingTabs)
  )
}

/** The active worktree has nothing left to render after this close. */
function emptiedActiveWorktree(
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
    activeTabIdByWorktree: { ...current.activeTabIdByWorktree, [worktreeId]: null },
    activeBrowserTabIdByWorktree: { ...current.activeBrowserTabIdByWorktree, [worktreeId]: null },
    activeFileIdByWorktree: { ...current.activeFileIdByWorktree, [worktreeId]: null },
    activeTabTypeByWorktree: {
      ...current.activeTabTypeByWorktree,
      [worktreeId]: 'terminal' as const
    }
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
  const remainingTabs = (state.unifiedTabsByWorktree[worktreeId] ?? []).length
  if (!landsOnEmptiedWorktree(state, worktreeId, remainingTabs)) {
    // Main dropped the last tab of a grid cell after the close's own reaction ran: hand over now.
    return (
      emptiedActiveWorktree(state, worktreeId, remainingTabs) && handOverEmptiedGridCell(worktreeId)
    )
  }
  set((current) => emptiedWorktreeLandingPatch(current, worktreeId))
  return true
}
