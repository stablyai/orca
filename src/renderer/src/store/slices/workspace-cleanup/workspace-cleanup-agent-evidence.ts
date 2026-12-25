import { getStructuredAgentSessionTabsByPaneKey } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import type { AppState } from '../../types'
import type { WorkspaceCleanupCandidate } from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import {
  canonicalExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getPtyExecutionHost } from '../../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import { resolveDispatchOwner } from './workspace-cleanup-dispatch-owner'
import { activeDispatchesByTab } from './workspace-cleanup-dispatches'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { makePaneKey, parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  getWorkspaceCleanupCandidateIdentity,
  resolveWorkspaceCleanupRemovalHostId
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import {
  buildActivityTabHostIndex,
  resolveActivityExecutionHostId
} from '@/components/activity/events/activity-event-builder-context'
import { buildWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/worktree-agent-rows'
import { selectLiveAgentStatusEntriesForWorktree } from '@/components/sidebar/workspace-card/activity/worktree-agent-row-selectors'
import { isExecutionHostAliasForWorktree } from '@/lib/workspace/ownership/worktree-execution-host-alias'
import {
  findIndexedDetectedWorktrees,
  findIndexedWorktreeOwnerForHost
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { translate } from '@/i18n/i18n'
import { collectCleanupOwnerHosts } from './workspace-cleanup-host-local-context'
import { getWorkspaceCleanupAgentStartedFailure } from './workspace-cleanup-preflight-failures'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../../workspaces/catalog/workspace-record-fields'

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

export type WorkspaceCleanupAgentEvidence = {
  status?: 'live' | 'unknown'
  unresolvedDispatch?: true
  finishedAgentCount: number | null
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
  const { byTab: jobsByTab, server } = activeDispatchesByTab(state)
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
    const owners = new Map(
      rows.filter((row) => row.rowSource !== 'subagent').map((row) => [row.paneKey, row])
    )
    const panes = new Set<string>()
    // A live Dispatch outlasts a dropped status row. A sibling's PTY cannot keep a dead worker live.
    if (jobsByTab.size) {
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
        const tabHost = hosts().get(worktreeId)?.get(tab.id)
        for (const { leafId, producer } of jobs) {
          const ptyId =
            layout?.ptyIdsByLeafId?.[leafId] ??
            (leaves.size === 1 && ptys.length === 1 ? ptys[0] : undefined)
          if (!leaves.has(leafId) || !ptyId || !live.has(ptyId)) {
            continue
          }
          ownerHosts ??= collectCleanupOwnerHosts(state, worktreeId, [
            ...(scannedHosts ?? []),
            ...worktreeCandidates
              .map(resolveWorkspaceCleanupRemovalHostId)
              .filter((host) => host !== null)
          ])
          const key = makePaneKey(tab.id, leafId)
          const connectionId = owners.get(key)?.entry.connectionId
          const ptyHost = getPtyExecutionHost(ptyId)
          const owner = resolveDispatchOwner(state, {
            worktreeId,
            owners: ownerHosts,
            tabId: tab.id,
            // A moved worker can leave its old tab stamp behind after the status row expires.
            tabHost:
              ptyHost === producer && !state.agentStatusByPaneKey.has(key) ? undefined : tabHost,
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
            panes.add(key)
          }
          if (!owner.hosts.size) {
            recordAgent(undefined, true, true)
          }
          for (const host of owner.hosts) {
            recordAgent(host, true, owner.unresolved)
          }
        }
      }
    }
    for (const row of rows) {
      if (row.rowSource !== 'subagent' && panes.has(row.paneKey)) {
        continue
      }
      const isLive = row.state === 'working' || row.state === 'blocked' || row.state === 'waiting'
      if (!isLive && (row.state !== 'done' || row.rowSource === 'subagent')) {
        continue
      }
      // Synthetic children display work owned by their actual parent pane.
      const owner = row.rowSource === 'subagent' ? owners.get(row.activationPaneKey ?? '') : row
      const leafId = owner && parsePaneKey(owner.paneKey)?.leafId
      const ptyIds = (owner && state.ptyIdsByTabId[owner.tab.id]) ?? []
      const ptyId =
        (owner &&
          leafId &&
          state.terminalLayoutsByTabId?.[owner.tab.id]?.ptyIdsByLeafId?.[leafId]) ||
        owner?.tab.ptyId ||
        owner?.entry.terminalHandle ||
        (ptyIds.length === 1 ? ptyIds[0] : undefined)
      const hostId = owner
        ? resolveActivityExecutionHostId(
            { worktreeId, tab: owner.tab },
            owner.entry,
            ptyId,
            hosts()
          )
        : undefined
      recordAgent(hostId, isLive)
    }

    function recordAgent(
      hostId: ExecutionHostId | undefined,
      isLive: boolean,
      unresolvedDispatch = false
    ): void {
      for (const candidate of worktreeCandidates) {
        const identity = getWorkspaceCleanupCandidateIdentity(candidate)
        const candidateHost = resolveWorkspaceCleanupRemovalHostId(candidate)
        const facts = evidence.get(identity)!
        if (!hostId || !candidateHost) {
          if (isLive) {
            facts.status = 'unknown'
            if (unresolvedDispatch) {
              facts.unresolvedDispatch = true
            }
          }
          facts.finishedAgentCount = null
        } else {
          const owner =
            findIndexedWorktreeOwnerForHost(
              selectWorktreesByRepo(state),
              worktreeId,
              candidateHost
            ) ??
            findIndexedDetectedWorktrees(selectDetectedWorktreesByRepo(state), worktreeId).find(
              (worktree) => isExecutionHostAliasForWorktree(candidateHost, worktree)
            )
          if (
            isExecutionHostAliasForWorktree(hostId, owner ?? { hostId: candidateHost }) ||
            (canonicalExecutionHostId(hostId) ?? hostId) === canonicalExecutionHostId(candidateHost)
          ) {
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
    }
  }
  return evidence
}
