import type { AppState } from '../../types'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import type { WorkspaceCleanupCandidate } from '#shared/workspace-cleanup/workspace-cleanup'
import {
  canonicalExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getPtyExecutionHost } from '#shared/terminal/pty/lifecycle/terminal-execution-host'
import { collectLeafIds } from '#shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { makePaneKey, parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  getWorkspaceCleanupCandidateIdentity,
  resolveWorkspaceCleanupRemovalHostId
} from '#shared/workspace-cleanup/workspace-cleanup-host-identity'
import { resolveActivityExecutionHostId } from '@/lib/workspace/activity/activity-tab-hosts'
import { isExecutionHostAliasForWorktree } from '@/lib/workspace/ownership/worktree-execution-host-alias'
import {
  findIndexedDetectedWorktrees,
  findIndexedWorktreeOwnerForHost
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { resolveDispatchOwner } from './workspace-cleanup-dispatch-owner'
import type { activeDispatchesByTab } from './workspace-cleanup-dispatches'
import { collectCleanupOwnerHosts } from './workspace-cleanup-host-local-context'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../../workspaces/catalog/workspace-record-fields'

export type WorkspaceCleanupAgentEvidence = {
  status?: 'live' | 'unknown'
  unresolvedDispatch?: true
  finishedAgentCount: number | null
}

/** One worktree ID, whose candidates can be checkouts on different hosts. */
export type CleanupWorkspaceAgents = {
  state: AppState
  worktreeId: string
  candidates: readonly WorkspaceCleanupCandidate[]
  evidence: ReadonlyMap<string, WorkspaceCleanupAgentEvidence>
  tabHosts: () => Map<string, ExecutionHostId | null> | undefined
  ownerRows: ReadonlyMap<string, DashboardAgentRow>
}

/**
 * A live Dispatch outlasts a dropped status row. A sibling's PTY cannot keep a dead worker live.
 * Returns the panes whose status rows need no second look.
 */
export function recordDispatchedAgents(
  workspace: CleanupWorkspaceAgents,
  tabs: readonly TerminalTab[],
  { byTab: jobsByTab, server }: ReturnType<typeof activeDispatchesByTab>,
  scannedHosts: ReadonlySet<ExecutionHostId> | undefined
): ReadonlySet<string> {
  const { state, worktreeId, candidates, tabHosts, ownerRows } = workspace
  const settledPanes = new Set<string>()
  if (!jobsByTab.size) {
    return settledPanes
  }
  let ownerHosts: ReadonlySet<ExecutionHostId> | undefined
  for (const tab of tabs) {
    const jobs = jobsByTab.get(tab.id)
    if (!jobs) {
      continue
    }
    const ptys = state.ptyIdsByTabId[tab.id] ?? (tab.ptyId ? [tab.ptyId] : [])
    const layout = state.terminalLayoutsByTabId?.[tab.id]
    const leaves = new Set(collectLeafIds(layout?.root))
    const live = new Set(ptys)
    const tabHost = tabHosts()?.get(tab.id)
    for (const { leafId, producer } of jobs) {
      const ptyId =
        layout?.ptyIdsByLeafId?.[leafId] ??
        (leaves.size === 1 && ptys.length === 1 ? ptys[0] : undefined)
      if (!leaves.has(leafId) || !ptyId || !live.has(ptyId)) {
        continue
      }
      ownerHosts ??= collectCleanupOwnerHosts(state, worktreeId, [
        ...(scannedHosts ?? []),
        ...candidates.map(resolveWorkspaceCleanupRemovalHostId).filter((host) => host !== null)
      ])
      const key = makePaneKey(tab.id, leafId)
      const connectionId = ownerRows.get(key)?.entry.connectionId
      const ptyHost = getPtyExecutionHost(ptyId)
      const owner = resolveDispatchOwner(state, {
        worktreeId,
        owners: ownerHosts,
        tabId: tab.id,
        // A moved worker can leave its old tab stamp behind after the status row expires.
        tabHost: ptyHost === producer && !state.agentStatusByPaneKey.has(key) ? undefined : tabHost,
        ptyId,
        producer,
        server,
        connectionId
      })
      if (!owner) {
        continue
      }
      // An unstamped live status can still belong to a different checkout of the same ID.
      if (
        !owner.unresolved &&
        (tabHost || connectionId !== undefined || ownerHosts.size < 2 || ptyHost)
      ) {
        settledPanes.add(key)
      }
      if (!owner.hosts.size) {
        recordAgent(workspace, undefined, true, true)
      }
      for (const host of owner.hosts) {
        recordAgent(workspace, host, true, owner.unresolved)
      }
    }
  }
  return settledPanes
}

export function recordAgentRows(
  workspace: CleanupWorkspaceAgents,
  rows: readonly DashboardAgentRow[],
  settledPanes: ReadonlySet<string>
): void {
  for (const row of rows) {
    if (row.rowSource !== 'subagent' && settledPanes.has(row.paneKey)) {
      continue
    }
    const isLive = row.state === 'working' || row.state === 'blocked' || row.state === 'waiting'
    if (!isLive && (row.state !== 'done' || row.rowSource === 'subagent')) {
      continue
    }
    recordAgent(workspace, agentRowHost(workspace, row), isLive)
  }
}

function agentRowHost(
  { state, tabHosts, ownerRows }: CleanupWorkspaceAgents,
  row: DashboardAgentRow
): ExecutionHostId | undefined {
  // Synthetic children display work owned by their actual parent pane.
  const owner = row.rowSource === 'subagent' ? ownerRows.get(row.activationPaneKey ?? '') : row
  if (!owner) {
    return undefined
  }
  const leafId = parsePaneKey(owner.paneKey)?.leafId
  const ptyIds = state.ptyIdsByTabId[owner.tab.id] ?? []
  const ptyId =
    (leafId && state.terminalLayoutsByTabId?.[owner.tab.id]?.ptyIdsByLeafId?.[leafId]) ||
    owner.tab.ptyId ||
    owner.entry.terminalHandle ||
    (ptyIds.length === 1 ? ptyIds[0] : undefined)
  return resolveActivityExecutionHostId(owner.tab.id, owner.entry, ptyId, tabHosts())
}

/** Counts one agent for every candidate it may run in. */
function recordAgent(
  workspace: CleanupWorkspaceAgents,
  hostId: ExecutionHostId | undefined,
  isLive: boolean,
  unresolvedDispatch = false
): void {
  for (const candidate of workspace.candidates) {
    const identity = getWorkspaceCleanupCandidateIdentity(candidate)
    const candidateHost = resolveWorkspaceCleanupRemovalHostId(candidate)
    const facts = workspace.evidence.get(identity)!
    if (!hostId || !candidateHost) {
      if (isLive) {
        facts.status = 'unknown'
        if (unresolvedDispatch) {
          facts.unresolvedDispatch = true
        }
      }
      facts.finishedAgentCount = null
    } else if (isCandidateHost(workspace, candidateHost, hostId)) {
      if (unresolvedDispatch) {
        facts.status = 'unknown'
        facts.unresolvedDispatch = true
        facts.finishedAgentCount = null
      } else if (isLive && facts.status !== 'unknown') {
        facts.status = 'live'
      } else if (!isLive && facts.finishedAgentCount !== null) {
        facts.finishedAgentCount += 1
      }
    }
  }
}

function isCandidateHost(
  { state, worktreeId }: CleanupWorkspaceAgents,
  candidateHost: ExecutionHostId,
  agentHost: ExecutionHostId
): boolean {
  const worktree =
    findIndexedWorktreeOwnerForHost(selectWorktreesByRepo(state), worktreeId, candidateHost) ??
    findIndexedDetectedWorktrees(selectDetectedWorktreesByRepo(state), worktreeId).find(
      (detected) => isExecutionHostAliasForWorktree(candidateHost, detected)
    )
  return (
    isExecutionHostAliasForWorktree(agentHost, worktree ?? { hostId: candidateHost }) ||
    (canonicalExecutionHostId(agentHost) ?? agentHost) === canonicalExecutionHostId(candidateHost)
  )
}
