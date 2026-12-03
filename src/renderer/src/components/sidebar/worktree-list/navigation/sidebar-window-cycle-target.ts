import { focusWindowByKey } from '@/lib/workspace/ownership/window-ownership-client'
import type { WorktreeNavHistoryEntry } from '@/store/slices/ui/workspace-navigation-history'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { PinnedWorktreeDisplayPolicy } from '../../../../../../shared/sidebar-list/row-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { RenderedWorkspaceRow } from './worktree-sidebar-row-preference'
import {
  resolveCycledSidebarTarget,
  type LastActiveCycleWorkspace
} from './worktree-keyboard-cycle'

export function resolveCycledWorkspaceRowOrFocusProjectWindow(
  args: {
    readonly rows: readonly HostSectionRow[]
    readonly pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
    readonly previewState: {
      readonly row: RenderedWorkspaceRow
      readonly fromWorktreeId: string | null
    } | null
    readonly focused: Worktree | null | undefined
    readonly focusedWorkspaceExecutionHostId: ExecutionHostId | null | undefined
    readonly activeWorktreeId: string | null
    readonly activeWorkspaceExecutionHostId: ExecutionHostId | null
    readonly lastActiveWorkspace: LastActiveCycleWorkspace | null
    readonly navHistory: readonly WorktreeNavHistoryEntry[]
    readonly navHistoryIndex: number
    readonly direction: 'up' | 'down'
  },
  onFocusProjectWindow: () => void
): RenderedWorkspaceRow | null {
  const preview =
    args.previewState && args.previewState.fromWorktreeId === args.activeWorktreeId
      ? args.previewState.row
      : null
  const target = resolveCycledSidebarTarget({
    rows: args.rows,
    pinnedDisplayPolicy: args.pinnedDisplayPolicy,
    activeWorktreeId: preview?.worktree.id ?? args.focused?.id ?? args.activeWorktreeId,
    activeWorkspaceExecutionHostId: preview
      ? getWorktreeExecutionHostId(preview.worktree, preview.repo)
      : args.focused
        ? (args.focusedWorkspaceExecutionHostId ?? null)
        : args.activeWorkspaceExecutionHostId,
    lastActiveWorkspace: args.lastActiveWorkspace,
    navHistory: args.navHistory,
    navHistoryIndex: args.navHistoryIndex,
    direction: args.direction
  })
  if (!target) {
    return null
  }
  if (target.kind === 'project-window') {
    onFocusProjectWindow()
    void focusWindowByKey(target.windowKey)
    return null
  }
  return target.row
}
