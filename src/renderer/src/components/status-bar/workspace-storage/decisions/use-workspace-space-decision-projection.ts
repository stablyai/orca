import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { useCallback, useMemo } from 'react'
import { groupWorkspaceSpaceDecisionInputs } from './workspace-space-decision-inputs'
import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import {
  getWorkspaceDecisionDetails,
  type WorkspaceDecisionDetails
} from './workspace-space-decision-details'
import { getWorkspaceSpaceDeleteState } from '../manager/workspace-space-state-resolution'
import { getWorkspaceSpaceWorktreeIdentity } from '../manager/workspace-space-delete-selection'
import type { WorkspaceSpaceWorktree } from '../../../../../../shared/workspace-disk-space/workspace-space-types'
import type { useWorkspaceSpaceManagerBindings } from '../manager/use-workspace-space-manager-bindings'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getIndexedWorktreesById } from '@/store/slices/worktrees/listing/worktree-catalog-index'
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
    gitStatusByWorktreeIdentity,
    hostedReviewCache,
    issueCache,
    linearIssueCache,
    migrationUnsupportedByPtyId,
    openFiles,
    ptyIdsByTabId,
    repos,
    runtimePaneTitlesByTabId,
    settings,
    tabsByWorktree,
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
  const groupedInputs = useMemo(
    () =>
      groupWorkspaceSpaceDecisionInputs(sourceRows, tabsByWorktree, {
        agentStatusByPaneKey,
        migrationUnsupportedByPtyId,
        openFiles
      }),
    [sourceRows, tabsByWorktree, agentStatusByPaneKey, migrationUnsupportedByPtyId, openFiles]
  )
  const decisionDetailsByWorktreeId = useMemo(() => {
    // Use the epoch’s clock so delete readiness and the store agree when hook evidence becomes stale.
    const agentStatusNow = getAgentStatusEpochNow(agentStatusEpoch)
    const details = new Map<string, WorkspaceDecisionDetails>()
    for (const worktree of sourceRows) {
      details.set(
        getWorkspaceSpaceWorktreeIdentity(worktree),
        getWorkspaceDecisionDetails(worktree, {
          worktreeRecord: worktree.executionHostId
            ? getWorktreeOnHostFromState(
                { worktreesByRepo },
                worktree.worktreeId,
                worktree.executionHostId
              )
            : worktree.isRemote
              ? undefined
              : getIndexedWorktreesById(worktreesByRepo, worktree.worktreeId).find(
                  (row) =>
                    !row.runtimeOwnerEnvironmentId &&
                    (!row.hostId || row.hostId === LOCAL_EXECUTION_HOST_ID)
                ),
          repos: getIndexedReposById(repos, worktree.repoId),
          tabsByWorktree,
          ptyIdsByTabId,
          agentStatusByPaneKey,
          migrationUnsupportedByPtyId,
          runtimePaneTitlesByTabId,
          openFiles,
          editorDrafts,
          browserTabsByWorktree,
          gitStatusByWorktreeIdentity,
          hostedReviewCache,
          issueCache,
          linearIssueCache,
          settings,
          activeWorktreeId,
          activeWorkspaceExecutionHostId,
          ...groupedInputs.get(worktree.worktreeId),
          now: agentStatusNow
        })
      )
    }
    return details
  }, [
    groupedInputs,
    activeWorktreeId,
    activeWorkspaceExecutionHostId,
    agentStatusEpoch,
    agentStatusByPaneKey,
    browserTabsByWorktree,
    editorDrafts,
    gitStatusByWorktreeIdentity,
    hostedReviewCache,
    issueCache,
    linearIssueCache,
    openFiles,
    ptyIdsByTabId,
    repos,
    migrationUnsupportedByPtyId,
    runtimePaneTitlesByTabId,
    settings,
    sourceRows,
    tabsByWorktree,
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
