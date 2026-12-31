import { useShallow } from '@/store/shallow'
import { branchName } from '@/lib/source-control/branches/branch-name'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { useCallback, useMemo } from 'react'
import {
  getWorkspaceSpaceWorktreeRecord,
  groupWorkspaceSpaceDecisionInputs
} from './workspace-space-decision-inputs'
import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import {
  getWorkspaceDecisionDetails,
  type WorkspaceDecisionDetails
} from './workspace-space-decision-details'
import { getWorkspaceSpaceDeleteState } from '../manager/workspace-space-state-resolution'
import { getWorkspaceSpaceWorktreeIdentity } from '../manager/workspace-space-delete-selection'
import type { WorkspaceSpaceWorktree } from '#shared/workspace-disk-space/workspace-space-types'
import type { useWorkspaceSpaceManagerBindings } from '../manager/use-workspace-space-manager-bindings'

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
  const scanGeneration = analysis?.scannedAt ?? null
  const projection = useMemo(() => {
    // Use the epoch’s clock so delete readiness and the store agree when hook evidence becomes stale.
    const agentStatusNow = getAgentStatusEpochNow(agentStatusEpoch)
    const details = new Map<string, WorkspaceDecisionDetails>()
    const names = new Map<number, string>()
    for (let index = 0; index < sourceRows.length; index++) {
      const worktree = sourceRows[index]!
      const worktreeRecord = getWorkspaceSpaceWorktreeRecord(worktreesByRepo, worktree)
      const detail = getWorkspaceDecisionDetails(worktree, {
        worktreeRecord,
        scanGeneration,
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
      details.set(getWorkspaceSpaceWorktreeIdentity(worktree), detail)
      // The panel's git status and scan can be newer than the store record, so their branch wins.
      const branch = detail.inspectedBranch ?? worktree.branch
      const liveName =
        branch && worktreeRecord?.displayNameMode === 'automatic'
          ? branchName(branch)
          : worktreeRecord?.displayName
      if (liveName?.trim() && liveName !== worktree.displayName) {
        names.set(index, liveName)
      }
    }
    return { decisionDetailsByWorktreeId: details, names }
  }, [
    scanGeneration,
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
  // Agent and Git status updates must not rebuild the treemap when no titles changed.
  const selectNames = useShallow((result: typeof projection) => result.names)
  const names = selectNames(projection)
  const displayRows = useMemo(() => {
    if (!names.size) {
      return sourceRows
    }
    const rows = sourceRows.slice()
    for (const [index, displayName] of names) {
      rows[index] = { ...rows[index]!, displayName }
    }
    return rows
  }, [sourceRows, names])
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
    displayRows,
    decisionDetailsByWorktreeId: projection.decisionDetailsByWorktreeId,
    getDeleteStateForWorktree,
    isWorktreeDeleting
  }
}
