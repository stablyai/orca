import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { FleetAgentStatusEvidence } from '#shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import type { PaneAgentsPart } from '../../agent-session/status/pane-agents-part'
import type { PtyRegistryPart } from '../../terminal/lifecycle/pty-registry-part'
import type { RuntimeOrchestrationPart } from '../../orchestration/runtime-orchestration-part'
import type { ReferenceAgentCandidate } from './runtime-reference-find'
import { paneIdentity } from './reference-chat-agents'

export type ReferenceAgentSource = {
  parts: {
    orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationFleetAgentStatusSnapshot'>
    agents: Pick<PaneAgentsPart, 'getAgentProviderSessionRows'>
    registry: Pick<PtyRegistryPart, 'getTerminalLivenessVerdict'>
  }
}

/** Adds the agent each pane last reported, except in panes a chat already stands for. */
export function appendTerminalAgents(
  append: (workspaceId: string, candidate: ReferenceAgentCandidate) => void,
  {
    runtime,
    chatPanes,
    connectionHosts,
    includesWorkspace
  }: {
    runtime: ReferenceAgentSource
    chatPanes: ReadonlySet<string>
    connectionHosts: ReadonlyMap<string, ExecutionHostId | null> | undefined
    includesWorkspace: (hostId: ExecutionHostId, workspaceId: string) => boolean
  }
): void {
  const providerSessions = groupProviderSessions(runtime.parts.agents.getAgentProviderSessionRows())
  const latest = latestEvidenceByPane(
    runtime.parts.orchestration.getOrchestrationFleetAgentStatusSnapshot()
  )
  for (const { binding, activity, deliveredAt } of latest) {
    if (!activity.worktreeId || !activity.agentType) {
      continue
    }
    const hostId = connectionHostId(activity.connectionId, connectionHosts)
    if (
      !hostId ||
      !includesWorkspace(hostId, activity.worktreeId) ||
      chatPanes.has(paneIdentity(hostId, activity.worktreeId, activity.paneKey))
    ) {
      continue
    }
    const rows =
      providerSessions.get(
        statusIdentity({
          connectionId: activity.connectionId,
          paneKey: activity.paneKey,
          agentType: activity.agentType,
          worktreeId: activity.worktreeId,
          receivedAt: deliveredAt
        })
      ) ?? []
    const sessionId = onlySessionId(rows)
    const terminal = binding.kind === 'unresolved' ? undefined : binding.terminalHandle
    append(activity.worktreeId, {
      hostId,
      agent: activity.agentType,
      ...(terminal ? { paneKey: activity.paneKey } : {}),
      ...(sessionId && terminal ? { sessionIds: [sessionId] } : {}),
      liveness: terminal
        ? (runtime.parts.registry.getTerminalLivenessVerdict(terminal)?.status ?? 'unverifiable')
        : 'unverifiable',
      ...(terminal ? { terminal } : {}),
      ...(binding.kind === 'worker' ? { mailbox: `dispatch:${binding.dispatchId}` } : {})
    })
  }
}

/** Ties a provider session to the one status report it came with. */
function statusIdentity(
  status: Pick<
    AgentStatusIpcPayload,
    'connectionId' | 'paneKey' | 'agentType' | 'worktreeId' | 'receivedAt'
  >
): string {
  return JSON.stringify([
    status.connectionId,
    status.paneKey,
    status.agentType,
    status.worktreeId,
    status.receivedAt
  ])
}

function groupProviderSessions(
  rows: readonly AgentStatusIpcPayload[]
): ReadonlyMap<string, readonly AgentStatusIpcPayload[]> {
  const byStatus = new Map<string, AgentStatusIpcPayload[]>()
  for (const row of rows) {
    if (row.providerSessionOnly || row.restoredUnconfirmed || !row.providerSession) {
      continue
    }
    const key = statusIdentity(row)
    const group = byStatus.get(key) ?? []
    group.push(row)
    byStatus.set(key, group)
  }
  return byStatus
}

function latestEvidenceByPane(
  snapshot: readonly FleetAgentStatusEvidence[]
): Iterable<FleetAgentStatusEvidence> {
  const latest = new Map<string, FleetAgentStatusEvidence>()
  for (const evidence of snapshot) {
    const { binding, activity } = evidence
    const key = JSON.stringify([activity.connectionId, activity.worktreeId, activity.paneKey])
    const previous = latest.get(key)
    if (
      !previous ||
      evidence.deliveredAt > previous.deliveredAt ||
      (evidence.deliveredAt === previous.deliveredAt && binding.kind === 'unresolved')
    ) {
      latest.set(key, evidence)
    }
  }
  return latest.values()
}

/** Null when repos on several hosts share the connection, so its host is unknown. */
function connectionHostId(
  connectionId: string | null,
  connectionHosts: ReadonlyMap<string, ExecutionHostId | null> | undefined
): ExecutionHostId | null | undefined {
  if (!connectionId) {
    return LOCAL_EXECUTION_HOST_ID
  }
  return connectionHosts?.has(connectionId)
    ? connectionHosts.get(connectionId)
    : toSshExecutionHostId(connectionId)
}

/** Undefined when the rows disagree: guessing could link another agent's session. */
function onlySessionId(rows: readonly AgentStatusIpcPayload[]): string | undefined {
  const sessionIds = new Set(
    rows.map((row) => row.providerSession?.id).filter((id) => id !== undefined)
  )
  return sessionIds.size === 1 ? [...sessionIds][0] : undefined
}
