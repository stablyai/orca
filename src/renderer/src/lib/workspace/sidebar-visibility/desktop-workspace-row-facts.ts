import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceRowFactReader } from '../../../../../shared/workspace-view/workspace-row-filters'
import {
  isAutomationGeneratedWorkspace,
  isCliCreatedWorkspace,
  isDefaultBranchWorkspace,
  isDetachedHeadWorkspace,
  isFolderRootWorkspace
} from '../../../../../shared/worktree/visibility/workspace-kinds'
import { isWorkspaceOwnedBySomeoneElse } from '../../../../../shared/workspace-view/workspace-creator-visibility'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  hiddenProjectRowFacts,
  type HiddenProjects
} from '../../../../../shared/project/catalog/hidden-projects'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../../../shared/window-ownership/window-claims'
import {
  isWorkspaceOwnedByOtherWindow,
  type WindowOwnershipLookup
} from '../../../../../shared/window-ownership/window-ownership-lookup'
import type { BrowserActivityTab } from './visible-worktree-activity-inputs'
import { isInactiveWorkspace } from '@/lib/workspace/activity/worktree-activity-state'
import { findRepoOfTwinSafeWorktree } from '@/store/repos/repo-host-identity'

export type DesktopWorkspaceRowFactInputs = {
  /** Every loaded repo row so same-id registrations on different hosts stay distinct; falls back to repoMap. */
  repos?: readonly Repo[]
  repoMap: ReadonlyMap<string, Repo>
  /** indexHiddenProjects over every repo row; repoMap keeps one row per id. */
  hiddenProjects: HiddenProjects
  defaultHostId: ExecutionHostId
  pairedDeviceIdsByEnvironment: ReadonlyMap<string, string>
  tabsByWorktree: Record<string, Pick<TerminalTab, 'id'>[]> | null
  ptyIdsByTabId?: Record<string, string[]> | null
  worktreeIdsWithLivePty?: ReadonlySet<string>
  browserTabsByWorktree?: Record<string, BrowserActivityTab[]> | null
  worktreeIdsWithLiveAgent: ReadonlySet<string>
  worktreeIdsWithStructuredChat?: ReadonlySet<string>
  /** Rows in a PTY-rebind grace window; read as unverifiable, never as asleep (#15996). */
  sleepingSweepExemptWorktreeIds?: ReadonlySet<string>
  /** Foreign-owned workspaces have their tabs evicted from this window's store, so never read as asleep. */
  windowOwnership?: WindowOwnershipLookup
  thisWindowKey?: string
}

export function buildDesktopWorkspaceRowFactReader(
  inputs: DesktopWorkspaceRowFactInputs
): WorkspaceRowFactReader<Worktree> {
  const repoOf = (worktree: Worktree): Repo | undefined =>
    inputs.repos
      ? findRepoOfTwinSafeWorktree(inputs.repos, worktree)
      : inputs.repoMap.get(worktree.repoId)
  const hostId = (worktree: Worktree): ExecutionHostId | null => {
    const repo = repoOf(worktree)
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
    isDefaultBranch: (worktree) => isDefaultBranchWorkspace(worktree, repoOf(worktree)),
    isFolderRoot: (worktree) => isFolderRootWorkspace(worktree, repoOf(worktree)),
    isAutomationCreated: isAutomationGeneratedWorkspace,
    isCliCreated: isCliCreatedWorkspace,
    isDetachedHead: isDetachedHeadWorkspace,
    isMainWorktree: (worktree) => worktree.isMainWorktree,
    isSleeping: (worktree) => {
      if (
        checkOtherWindowOwner &&
        isWorkspaceOwnedByOtherWindow(
          ownership,
          workspaceIdentityOf(
            getWorktreeExecutionHostId(worktree, repoOf(worktree), inputs.defaultHostId),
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
