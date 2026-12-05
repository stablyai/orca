import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getSharedWorktreeAgentRowsSelector } from '@/components/sidebar/workspace-card/activity/worktree-agent-rows-projection'
import { activateWorktreeAgentPane } from '@/components/sidebar/workspace-card/activity/use-worktree-agent-activation'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  folderWorkspaceKey,
  getActiveSidebarWorkspaceId
} from '../../../../../shared/workspace/identity/workspace-scope'

type AppState = ReturnType<typeof useAppStore.getState>

/** Lower tier wins: 1 an agent needs you, 2 an unseen finished turn, 3 marked unread. */
type AttentionTier = 1 | 2 | 3

export type AttentionCandidate = {
  /** A worktree id, or `folder:<id>` for a folder workspace. */
  workspaceId: string
  hostId: ExecutionHostId | undefined
  tier: AttentionTier
  /** When it started waiting; the longest wait goes first within a tier. */
  since: number
}

type CandidateWorkspace = {
  workspaceId: string
  hostId: ExecutionHostId | undefined
  isUnread: boolean
  lastActivityAt: number
}

function listCandidateWorkspaces(state: AppState): CandidateWorkspace[] {
  const worktrees = getIndexedAllWorktrees(selectWorktreesByRepo(state))
    .filter((worktree) => !worktree.isArchived)
    .map((worktree) => ({
      workspaceId: worktree.id,
      hostId: worktree.hostId,
      isUnread: worktree.isUnread,
      lastActivityAt: worktree.lastActivityAt ?? 0
    }))
  const folders = selectFolderWorkspaces(state)
    .filter((folder) => !folder.isArchived)
    .map((folder) => ({
      workspaceId: folderWorkspaceKey(folder.id),
      hostId: folder.executionHostId ?? undefined,
      isUnread: folder.isUnread,
      lastActivityAt: folder.lastActivityAt
    }))
  return [...worktrees, ...folders]
}

/** Uses the Smart sort's attention classes so the shortcut never disagrees with the sidebar. */
export function collectAttentionCandidates(
  state: AppState,
  now = Date.now()
): AttentionCandidate[] {
  const candidates: AttentionCandidate[] = []
  for (const workspace of listCandidateWorkspaces(state)) {
    const attention = state.agentStatusByPaneKey.projection.attention(
      workspace.workspaceId,
      workspace.lastActivityAt,
      now
    )
    const tier: AttentionTier | null =
      attention.cls === 1 || attention.cls === 2 ? attention.cls : workspace.isUnread ? 3 : null
    if (tier === null) {
      continue
    }
    candidates.push({
      workspaceId: workspace.workspaceId,
      hostId: workspace.hostId,
      tier,
      since: tier === 3 ? workspace.lastActivityAt : attention.attentionTimestamp
    })
  }
  return candidates.sort((a, b) => a.tier - b.tier || a.since - b.since)
}

function isSameWorkspace(
  candidate: AttentionCandidate,
  activeId: string,
  activeHostId: ExecutionHostId | null | undefined
): boolean {
  return (
    candidate.workspaceId === activeId &&
    (!activeHostId || !candidate.hostId || candidate.hostId === activeHostId)
  )
}

/** The candidate after the active workspace, wrapping, so repeated presses walk the queue. */
export function pickNextAttentionCandidate(
  candidates: readonly AttentionCandidate[],
  activeId: string | null,
  activeHostId: ExecutionHostId | null | undefined
): AttentionCandidate | null {
  if (candidates.length === 0) {
    return null
  }
  const activeIndex = activeId
    ? candidates.findIndex((candidate) => isSameWorkspace(candidate, activeId, activeHostId))
    : -1
  return candidates[(activeIndex + 1) % candidates.length]
}

function pickAgentRow(rows: readonly DashboardAgentRow[]): DashboardAgentRow | undefined {
  const waitingSince = (row: DashboardAgentRow): number => row.entry.stateStartedAt || row.startedAt
  const needs = rows.filter((row) => row.state === 'blocked' || row.state === 'waiting')
  const pool = needs.length > 0 ? needs : rows.filter((row) => row.state === 'done')
  return pool.toSorted((a, b) => waitingSince(a) - waitingSince(b))[0]
}

/** Opens the workspace at the agent pane that is waiting, or the workspace itself when no pane is. */
function revealAttentionCandidate(state: AppState, candidate: AttentionCandidate): void {
  const rows = getSharedWorktreeAgentRowsSelector(candidate.workspaceId, candidate.hostId)(state)
  const row = pickAgentRow(rows)
  if (row) {
    activateWorktreeAgentPane(candidate.workspaceId, row.tab.id, row.paneKey, candidate.hostId)
    return
  }
  activateAndRevealWorkspace(candidate.workspaceId, { executionHostId: candidate.hostId })
}

/** Steps to the next workspace waiting on the user, or says nothing is. */
export function goToNextAttentionWorkspace(): void {
  const state = useAppStore.getState()
  const next = pickNextAttentionCandidate(
    collectAttentionCandidates(state),
    getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId),
    state.activeWorkspaceExecutionHostId
  )
  if (!next) {
    toast.info(translate('workspaceAttention.nothingWaiting', 'Nothing needs you right now'))
    return
  }
  revealAttentionCandidate(state, next)
}
