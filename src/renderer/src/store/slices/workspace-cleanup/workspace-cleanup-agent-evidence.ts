import { getStructuredAgentSessionTabsByPaneKey } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import type { AppState } from '../../types'
import type { WorkspaceCleanupCandidate } from '#shared/workspace-cleanup/workspace-cleanup'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { activeDispatchesByTab } from './workspace-cleanup-dispatches'
import {
  getWorkspaceCleanupCandidateIdentity,
  resolveWorkspaceCleanupRemovalHostId
} from '#shared/workspace-cleanup/workspace-cleanup-host-identity'
import { buildActivityTabHostIndex } from '@/lib/workspace/activity/activity-tab-hosts'
import { buildWorktreeAgentRows } from '@/store/slices/agent-status/projection/worktree-agent-rows'
import { selectLiveAgentStatusEntriesForWorktree } from '@/lib/workspace/activity/worktree-agent-row-selectors'
import { translate } from '@/i18n/i18n'
import {
  recordAgentRows,
  recordDispatchedAgents,
  type CleanupWorkspaceAgents,
  type WorkspaceCleanupAgentEvidence
} from './workspace-cleanup-workspace-agents'
import { getWorkspaceCleanupAgentStartedFailure } from './workspace-cleanup-preflight-failures'

export function assertWorkspaceCleanupAgentStopApproved(
  state: AppState,
  candidate: WorkspaceCleanupCandidate,
  approvedCandidate: WorkspaceCleanupCandidate | undefined,
  scannedHosts?: ReadonlySet<ExecutionHostId>
): void {
  const evidence = getWorkspaceCleanupAgentEvidence(state, [candidate], scannedHosts).get(
    getWorkspaceCleanupCandidateIdentity(candidate)
  )
  if (evidence?.status === 'unknown') {
    throw new Error(
      translate(
        'auto.store.slices.workspace.cleanup.hostUnresolved',
        'Orca cannot tell which host owns this workspace. Refresh projects and review it again.'
      )
    )
  }
  if (
    evidence?.status === 'live' &&
    (!approvedCandidate?.blockers.includes('live-agent') ||
      approvedCandidate.worktreeId !== candidate.worktreeId ||
      resolveWorkspaceCleanupRemovalHostId(approvedCandidate) !==
        resolveWorkspaceCleanupRemovalHostId(candidate))
  ) {
    throw new Error(
      getWorkspaceCleanupAgentStartedFailure(
        {
          ...candidate,
          executionHostId: resolveWorkspaceCleanupRemovalHostId(candidate)
        },
        candidate
      ).message
    )
  }
}

/** Missing ownership remains a refusal, rather than becoming another host's agent or idle. */
export function getWorkspaceCleanupAgentEvidence(
  state: AppState,
  candidates: readonly WorkspaceCleanupCandidate[],
  scannedHosts?: ReadonlySet<ExecutionHostId>
): Map<string, WorkspaceCleanupAgentEvidence> {
  const evidence = new Map<string, WorkspaceCleanupAgentEvidence>()
  let hostIndex: ReturnType<typeof buildActivityTabHostIndex> | undefined
  const hosts = () => (hostIndex ??= buildActivityTabHostIndex(state.unifiedTabsByWorktree))
  const dispatches = activeDispatchesByTab(state)
  const representedTabs = state.unifiedTabsByWorktree
    ? getStructuredAgentSessionTabsByPaneKey(state.unifiedTabsByWorktree)
    : undefined
  const candidatesByWorktreeId = new Map<string, WorkspaceCleanupCandidate[]>()
  for (const candidate of candidates) {
    const group = candidatesByWorktreeId.get(candidate.worktreeId) ?? []
    group.push(candidate)
    evidence.set(getWorkspaceCleanupCandidateIdentity(candidate), {
      finishedAgentCount: resolveWorkspaceCleanupRemovalHostId(candidate) ? 0 : null
    })
    candidatesByWorktreeId.set(candidate.worktreeId, group)
  }
  for (const [worktreeId, worktreeCandidates] of candidatesByWorktreeId) {
    const tabs = state.tabsByWorktree[worktreeId] ?? []
    const rows = buildWorktreeAgentRows({
      tabs,
      representedTabs,
      entries: selectLiveAgentStatusEntriesForWorktree(state, worktreeId),
      runtimePaneTitlesByTabId: state.runtimePaneTitlesByTabId,
      ptyIdsByTabId: state.ptyIdsByTabId,
      terminalLayoutsByTabId: state.terminalLayoutsByTabId,
      runtimeAgentOrchestrationByPaneKey: state.runtimeAgentOrchestrationByPaneKey,
      paneForegroundAgentByPaneKey: state.paneForegroundAgentByPaneKey,
      now: Date.now()
    })
    const workspace: CleanupWorkspaceAgents = {
      state,
      worktreeId,
      candidates: worktreeCandidates,
      evidence,
      tabHosts: () => hosts().get(worktreeId),
      ownerRows: new Map(
        rows.filter((row) => row.rowSource !== 'subagent').map((row) => [row.paneKey, row])
      )
    }
    const settledPanes = recordDispatchedAgents(workspace, tabs, dispatches, scannedHosts)
    recordAgentRows(workspace, rows, settledPanes)
  }
  return evidence
}
