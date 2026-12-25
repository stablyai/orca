import { useCallback, useMemo } from 'react'
import {
  getWorkspaceSpaceWindowStateOwners,
  groupWorkspaceSpaceDecisionInputs
} from './workspace-space-decision-inputs'
import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import {
  getWorkspaceDecisionDetails,
  type WorkspaceDecisionDetails
} from './workspace-space-decision-details'
import { getWorkspaceSpaceDeleteState } from '../manager/workspace-space-state-resolution'
import { getWorkspaceSpaceWorktreeIdentity } from '../manager/workspace-space-delete-selection'
import type { WorkspaceSpaceWorktree } from '../../../../../../shared/workspace-disk-space/workspace-space-types'
import type { useWorkspaceSpaceManagerBindings } from '../manager/use-workspace-space-manager-bindings'
import { getWorktreeOnHostFromState } from '@/store/workspaces/selection/worktree-on-host-selector'

type WorkspaceSpaceManagerBindings = ReturnType<typeof useWorkspaceSpaceManagerBindings>

export function useWorkspaceSpaceDecisionProjection(bindings: WorkspaceSpaceManagerBindings) {
  const {
    activeWorktreeId,
    activeWorkspaceExecutionHostId,
    agentStatusEpoch,
    agentStatusByPaneKey,
    analysis,
    browserTabsByWorktree,
    deleteStateByWorktreeId,
    editorDrafts,
    gitStatusByWorktree,
    gitStatusByWorktreeIdentity,
    hostedReviewCache,
    issueCache,
    linearIssueCache,
    migrationUnsupportedByPtyId,
    openFiles,
    ptyIdsByTabId,
    remoteStatusesByWorktree,
    repoMap,
    repos,
    runtimePaneTitlesByTabId,
    settings,
    tabsByWorktree,
    worktreeMap,
    worktreesByRepo
  } = bindings

  const sourceRows = useMemo(() => analysis?.worktrees ?? [], [analysis?.worktrees])
  const worktreeIdCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const row of sourceRows) {
      counts.set(row.worktreeId, (counts.get(row.worktreeId) ?? 0) + 1)
    }
    return counts
  }, [sourceRows])
  const ownerHints = useMemo(
    () => ({
      activeWorktreeId,
      activeExecutionHostId: activeWorkspaceExecutionHostId,
      hasCatalogRecord: (row: Pick<WorkspaceSpaceWorktree, 'worktreeId' | 'executionHostId'>) =>
        getWorktreeOnHostFromState({ worktreesByRepo }, row.worktreeId, row.executionHostId) !==
        undefined
    }),
    [activeWorktreeId, activeWorkspaceExecutionHostId, worktreesByRepo]
  )
  const windowStateOwners = useMemo(
    () => getWorkspaceSpaceWindowStateOwners(sourceRows, ownerHints),
    [sourceRows, ownerHints]
  )
  const groupedInputs = useMemo(
    () =>
      groupWorkspaceSpaceDecisionInputs(
        sourceRows,
        tabsByWorktree,
        { agentStatusByPaneKey, migrationUnsupportedByPtyId, openFiles },
        ownerHints
      ),
    [
      sourceRows,
      tabsByWorktree,
      agentStatusByPaneKey,
      migrationUnsupportedByPtyId,
      openFiles,
      ownerHints
    ]
  )
  const decisionDetailsByWorktreeId = useMemo(() => {
    // Use the epoch’s clock so delete readiness and the store agree when hook evidence becomes stale.
    const agentStatusNow = getAgentStatusEpochNow(agentStatusEpoch)
    const details = new Map<string, WorkspaceDecisionDetails>()
    for (const worktree of sourceRows) {
      const identity = getWorkspaceSpaceWorktreeIdentity(worktree)
      details.set(
        identity,
        getWorkspaceDecisionDetails(worktree, {
          repoMap,
          worktreeMap,
          worktreeRecord: getWorktreeOnHostFromState(
            { worktreesByRepo },
            worktree.worktreeId,
            worktree.executionHostId
          ),
          repos,
          tabsByWorktree,
          ptyIdsByTabId,
          agentStatusByPaneKey,
          migrationUnsupportedByPtyId,
          ownsWindowState: windowStateOwners.get(worktree.worktreeId) === identity,
          runtimePaneTitlesByTabId,
          openFiles,
          editorDrafts,
          browserTabsByWorktree,
          gitStatusByWorktree,
          gitStatusByWorktreeIdentity,
          remoteStatusesByWorktree,
          hostedReviewCache,
          issueCache,
          linearIssueCache,
          settings,
          activeWorktreeId,
          activeWorkspaceExecutionHostId,
          ...groupedInputs.get(identity),
          now: agentStatusNow
        })
      )
    }
    return details
  }, [
    groupedInputs,
    windowStateOwners,
    activeWorktreeId,
    activeWorkspaceExecutionHostId,
    agentStatusEpoch,
    agentStatusByPaneKey,
    browserTabsByWorktree,
    editorDrafts,
    gitStatusByWorktree,
    gitStatusByWorktreeIdentity,
    hostedReviewCache,
    issueCache,
    linearIssueCache,
    openFiles,
    ptyIdsByTabId,
    repoMap,
    repos,
    remoteStatusesByWorktree,
    migrationUnsupportedByPtyId,
    runtimePaneTitlesByTabId,
    settings,
    sourceRows,
    tabsByWorktree,
    worktreeMap,
    worktreesByRepo
  ])
  const getDeleteStateForWorktree = useCallback(
    (worktree: WorkspaceSpaceWorktree) =>
      getWorkspaceSpaceDeleteState(
        worktree,
        deleteStateByWorktreeId,
        (worktreeIdCounts.get(worktree.worktreeId) ?? 0) > 1
      ),
    [deleteStateByWorktreeId, worktreeIdCounts]
  )
  const isWorktreeDeleting = useCallback(
    (worktree: WorkspaceSpaceWorktree): boolean =>
      getDeleteStateForWorktree(worktree)?.isDeleting ?? false,
    [getDeleteStateForWorktree]
  )

  return {
    sourceRows,
    decisionDetailsByWorktreeId,
    getDeleteStateForWorktree,
    isWorktreeDeleting
  }
}
