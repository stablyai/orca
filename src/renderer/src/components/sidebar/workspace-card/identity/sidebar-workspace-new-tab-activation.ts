import { useAppStore } from '@/store/index'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { isActiveSidebarWorkspace } from '../../../../../../shared/sidebar-list/selection/active-workspace'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  activateAndRevealFolderWorkspaceWithOutcome,
  activateAndRevealWorktreeWithOutcome
} from '@/lib/workspace/activation/worktree-activation'
import { resumeEphemeralVmWorkspace } from '@/lib/workspace/activation/sidebar-worktree-activation'
import { findPendingWorktreeCreationId } from '@/lib/workspace/creation/pending-worktree-creation'
import { recordRendererCrashBreadcrumb } from '@/diagnostics/crash-reporting/crash-breadcrumb-recorder'

export function canShowWorkspaceNewTabQuickAction(args: {
  affiliateListMode: boolean
  compactLine: boolean
  isWindowMarker: boolean
  isDeleting: boolean
  isRenaming: boolean
  isArchived: boolean
  isRuntimeUnreachable: boolean
  showDeleteQuickAction: boolean
}): boolean {
  // Why: yield the trailing slot to Option-delete and omit rows that cannot open a tab in this window.
  return (
    !args.affiliateListMode &&
    !args.compactLine &&
    !args.isWindowMarker &&
    !args.isDeleting &&
    !args.isRenaming &&
    !args.isArchived &&
    !args.isRuntimeUnreachable &&
    !args.showDeleteQuickAction
  )
}

export function resolveSidebarNewTabGroupId(
  activeGroupId: string | undefined,
  firstGroupId: string | undefined,
  worktreeId: string
): string {
  return activeGroupId ?? firstGroupId ?? worktreeId
}

export function activateWorktreeForSidebarNewTab(args: {
  worktree: Worktree
  repo: Repo | undefined
  activationRowKey?: string
  onWorktreeCardClick?: () => void
  onImmediateActivate?: (worktreeId: string, rowKey: string | undefined) => void
  onActivate?: () => void
}): boolean {
  const { worktree, repo, activationRowKey, onWorktreeCardClick, onImmediateActivate, onActivate } =
    args
  const state = useAppStore.getState()
  const executionHostId = worktree.hostId ?? (repo ? getRepoExecutionHostId(repo) : undefined)
  const alreadyActive =
    state.activeView === 'terminal' &&
    (executionHostId
      ? // Why: a null active host is not a wildcard here; the tab must land on this card's host.
        state.activeWorktreeId === worktree.id &&
        state.activeWorkspaceExecutionHostId === executionHostId
      : isActiveSidebarWorkspace(worktree, {
          worktreeId: state.activeWorktreeId,
          hostId: state.activeWorkspaceExecutionHostId
        }))
  onWorktreeCardClick?.()
  if (alreadyActive) {
    return true
  }

  recordRendererCrashBreadcrumb('sidebar_worktree_activate', {
    worktreeId: worktree.id,
    repoId: worktree.repoId,
    wasActive: false,
    source: 'sidebar_new_tab_button'
  })
  onImmediateActivate?.(worktree.id, activationRowKey)

  const workspaceScope = parseWorkspaceKey(worktree.id)
  if (workspaceScope?.type === 'folder') {
    const outcome = activateAndRevealFolderWorkspaceWithOutcome(workspaceScope.folderWorkspaceId, {
      navigationIntent: 'user-open',
      // Why: the user already chose a tab from the + menu; skip seeding an extra bare shell.
      providesInitialSurface: true,
      showWorkspaceList: true,
      revealInSidebar: false,
      ...(executionHostId ? { executionHostId } : {})
    })
    if ('refused' in outcome) {
      return false
    }
    onActivate?.()
    return true
  }

  const pendingCreation = Boolean(
    findPendingWorktreeCreationId(state.pendingWorktreeCreations, worktree.id)
  )
  const outcome = activateAndRevealWorktreeWithOutcome(worktree.id, {
    navigationIntent: 'user-open',
    providesInitialSurface: true,
    showWorkspaceList: true,
    revealInSidebar: false,
    ...(executionHostId ? { executionHostId } : {})
  })
  if ('refused' in outcome) {
    return false
  }
  // Why: a pending checkout only shows its setup progress; the previous workspace (or the same ID
  // on another host) stays active, so creating now would put the file or tab there instead.
  if (pendingCreation) {
    const after = useAppStore.getState()
    const cardIsActive =
      after.activeWorktreeId === worktree.id &&
      (!executionHostId || after.activeWorkspaceExecutionHostId === executionHostId)
    if (!cardIsActive) {
      return false
    }
  }
  void resumeEphemeralVmWorkspace(worktree.id)
  onActivate?.()
  return true
}
