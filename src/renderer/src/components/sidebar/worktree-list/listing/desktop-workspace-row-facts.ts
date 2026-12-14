import { isWorktreeRetiredByRemoval } from '../../../../../../shared/worktree/removal/removal-visibility'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { resolveHostMatchingGroupRepo } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-index'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceRowFactReader } from '../../../../../../shared/workspace-view/workspace-row-filters'
import {
  isAutomationGeneratedWorkspace,
  isCliCreatedWorkspace,
  isDefaultBranchWorkspace,
  isDetachedHeadWorkspace
} from '../../../../../../shared/worktree/visibility/workspace-kinds'
import { isWorkspaceOwnedBySomeoneElse } from '../../../../../../shared/workspace-view/workspace-creator-visibility'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  hiddenProjectRowFacts,
  type HiddenProjects
} from '../../../../../../shared/project/catalog/hidden-projects'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../../../../shared/window-ownership/window-claims'
import {
  isWorkspaceOwnedByOtherWindow,
  type WindowOwnershipLookup
} from '../../../../../../shared/window-ownership/window-ownership-lookup'
import { isInactiveWorkspace } from '@/lib/workspace/activity/worktree-activity-state'

export type DesktopWorkspaceRowFactInputs = {
  repoMap: ReadonlyMap<string, Repo>
  /** indexHiddenProjects over every repo row; repoMap keeps one row per id. */
  hiddenProjects: HiddenProjects
  defaultHostId: ExecutionHostId
  pairedDeviceIdsByEnvironment: ReadonlyMap<string, string>
  tabsByWorktree: Record<string, Pick<TerminalTab, 'id'>[]> | null
  ptyIdsByTabId?: Record<string, string[]> | null
  worktreeIdsWithLivePty?: ReadonlySet<string>
  browserTabsByWorktree?: Record<string, { id: string }[]> | null
  worktreeIdsWithLiveAgent: ReadonlySet<string>
  worktreeIdsWithStructuredChat?: ReadonlySet<string>
  /** Rows in a PTY-rebind grace window; read as unverifiable, never as asleep (#15996). */
  sleepingSweepExemptWorktreeIds?: ReadonlySet<string>
  /** Foreign-owned workspaces have their tabs evicted from this window's store, so never read as asleep. */
  windowOwnership?: WindowOwnershipLookup
  thisWindowKey?: string
  /** Folder workspace id to its project group. Missing ids stay visible. */
  folderGroupIdByWorkspaceId?: ReadonlyMap<string, string>
  /** Prefer the row host's registration when the same repo id exists on several hosts. */
  repoOf?: (
    worktree: Pick<Worktree, 'repoId' | 'hostId' | 'runtimeOwnerEnvironmentId'>
  ) => Repo | undefined
}

export function buildDesktopWorkspaceRowFactReader(
  inputs: DesktopWorkspaceRowFactInputs
): WorkspaceRowFactReader<Worktree> {
  const hostId = (worktree: Worktree): ExecutionHostId | null => {
    const repo = inputs.repoMap.get(worktree.repoId)
    return repo ? getWorktreeExecutionHostId(worktree, repo, inputs.defaultHostId) : null
  }
  const ownership = inputs.windowOwnership
  const thisWindowKey = inputs.thisWindowKey ?? MAIN_WINDOW_KEY
  const checkOtherWindowOwner =
    ownership !== undefined &&
    (thisWindowKey === MAIN_WINDOW_KEY
      ? ownership.hasNonMainOwners
      : ownership.primaryClaimByWindowKey.has(thisWindowKey))
  return {
    isArchived: (worktree) => worktree.isArchived || isWorktreeRetiredByRemoval(worktree),
    ...hiddenProjectRowFacts(inputs.hiddenProjects),
    isFolderWorkspace: (worktree) => worktree.id.length > 7 && worktree.id.startsWith('folder:'),
    repoId: (worktree) => worktree.repoId,
    hostId,
    isOtherClient: (worktree) =>
      isWorkspaceOwnedBySomeoneElse(worktree, inputs.pairedDeviceIdsByEnvironment),
    isDefaultBranch: (worktree) =>
      isDefaultBranchWorkspace(worktree, inputs.repoMap.get(worktree.repoId)),
    isAutomationCreated: isAutomationGeneratedWorkspace,
    isCliCreated: isCliCreatedWorkspace,
    isDetachedHead: isDetachedHeadWorkspace,
    isMainWorktree: (worktree) => worktree.isMainWorktree,
    projectGroupId: (worktree) => {
      if (worktree.id.startsWith('folder:')) {
        const folderId = worktree.id.slice('folder:'.length)
        if (!inputs.folderGroupIdByWorkspaceId?.has(folderId)) {
          return undefined
        }
        return inputs.folderGroupIdByWorkspaceId.get(folderId) ?? null
      }
      const repo = resolveHostMatchingGroupRepo(worktree, inputs)
      // A known registration that omits the field is ungrouped; only a missing repo stays unknown.
      return repo ? (repo.projectGroupId ?? null) : undefined
    },
    isSleeping: (worktree) => {
      if (
        checkOtherWindowOwner &&
        isWorkspaceOwnedByOtherWindow(
          ownership,
          workspaceIdentityOf(
            getWorktreeExecutionHostId(
              worktree,
              inputs.repoMap.get(worktree.repoId),
              inputs.defaultHostId
            ),
            worktree.id
          ),
          thisWindowKey
        )
      ) {
        return false
      }
      return (
        inputs.sleepingSweepExemptWorktreeIds?.has(worktree.id) !== true &&
        isInactiveWorkspace(
          worktree.id,
          inputs.tabsByWorktree,
          inputs.ptyIdsByTabId,
          inputs.browserTabsByWorktree,
          inputs.worktreeIdsWithLiveAgent,
          inputs.worktreeIdsWithStructuredChat,
          inputs.worktreeIdsWithLivePty
        )
      )
    }
  }
}
