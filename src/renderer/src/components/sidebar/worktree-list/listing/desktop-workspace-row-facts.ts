import { isWorktreeRetiredByRemoval } from '../../../../../../shared/worktree/removal/removal-visibility'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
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
import { isInactiveWorkspace } from '@/lib/workspace/activity/worktree-activity-state'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import {
  selectWorkspaceLastActivityAt,
  type ActivityStamps
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { workspaceIdleMs } from '../../../../../../shared/workspace-view/inactive-workspace-visibility'

export type DesktopWorkspaceRowFactInputs = {
  repoMap: ReadonlyMap<string, Repo>
  /** indexHiddenProjects over every repo row; repoMap keeps one row per id. */
  hiddenProjects: HiddenProjects
  defaultHostId: ExecutionHostId
  pairedDeviceIdsByEnvironment: ReadonlyMap<string, string>
  tabsByWorktree: Record<string, Pick<TerminalTab, 'id'>[]> | null
  ptyIdsByTabId: Record<string, string[]> | null
  browserTabsByWorktree?: Record<string, { id: string }[]> | null
  worktreeIdsWithLiveAgent: ReadonlySet<string>
  worktreeIdsWithStructuredChat?: ReadonlySet<string>
  /** Rows in a PTY-rebind grace window; read as unverifiable, never as asleep (#15996). */
  sleepingSweepExemptWorktreeIds?: ReadonlySet<string>
  /** The clock "Hide inactive" measures from (inactiveWorkspaceClock); absent or 0 while that filter is off. */
  inactiveWorkspaceNow?: number
  /** This window's visits, which count as activity for "Hide inactive". */
  lastVisitedAtByWorktreeId?: Readonly<Record<string, number>>
  /** The workspace on screen, never swept as inactive. */
  activeWorktreeId?: string | null
  /** Live activity that records lag between catalog refreshes; read only while "Hide inactive" is on. */
  worktreeActivityStamps?: ActivityStamps
  /** Agents still working or asking the user, however stale their last status. */
  worktreeIdsWithUnfinishedAgent?: ReadonlySet<string>
}

export function buildDesktopWorkspaceRowFactReader(
  inputs: DesktopWorkspaceRowFactInputs
): WorkspaceRowFactReader<Worktree> {
  const hostId = (worktree: Worktree): ExecutionHostId | null => {
    const repo = inputs.repoMap.get(worktree.repoId)
    return repo ? getWorktreeExecutionHostId(worktree, repo, inputs.defaultHostId) : null
  }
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
    isSleeping: (worktree) =>
      inputs.sleepingSweepExemptWorktreeIds?.has(worktree.id) !== true &&
      isInactiveWorkspace(
        worktree.id,
        inputs.tabsByWorktree,
        inputs.ptyIdsByTabId,
        inputs.browserTabsByWorktree,
        inputs.worktreeIdsWithLiveAgent,
        inputs.worktreeIdsWithStructuredChat
      ),
    idleMs: (worktree) =>
      workspaceIdleMs({
        lastActiveAt: inputs.worktreeActivityStamps
          ? selectWorkspaceLastActivityAt(inputs.worktreeActivityStamps, worktree)
          : worktree.lastActivityAt,
        lastVisitedAt: getWorktreeVisitTimestamp(inputs.lastVisitedAtByWorktreeId, worktree),
        // Pinning keeps a workspace in view, so it counts as in use.
        inUse:
          worktree.isPinned ||
          worktree.id === inputs.activeWorktreeId ||
          inputs.worktreeIdsWithLiveAgent.has(worktree.id) ||
          inputs.worktreeIdsWithUnfinishedAgent?.has(worktree.id) === true,
        now: inputs.inactiveWorkspaceNow ?? 0
      })
  }
}
