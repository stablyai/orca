import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { FleetAgentStatusEvidence } from '../../../../shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import type { PtyLivenessVerdict } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { composeWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../shared/agent-session/identity/orca-session-address'
import { peekOpenedAgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store-slot'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { structuredSessionMailReach } from '../../orchestration/mailbox/routing/structured-session-mail-address'
import {
  clearedInto,
  conversationRecordReader,
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { observeStructuredSession } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { agentSessionRestValid } from '../../../../shared/agent-session/lifecycle/leases/agent-session-rested-at'
import { structuredSessionWorkerAsleep } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-rest'
import { structuredWorkerHostScope } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import type { ReferenceAgentCandidate, ReferenceAgentIndex } from './runtime-reference-find'

export type ReferenceAgentSource = {
  getOrchestrationFleetAgentStatusSnapshot: () => readonly FleetAgentStatusEvidence[]
  getAgentProviderSessionRows: () => AgentStatusIpcPayload[]
  getTerminalLivenessVerdict: (handle: string) => PtyLivenessVerdict | null
}

export function referenceConnectionHosts(
  repos: readonly Repo[]
): Map<string, ExecutionHostId | null> {
  const hosts = new Map<string, ExecutionHostId | null>()
  for (const repo of repos) {
    if (!repo.connectionId) {
      continue
    }
    const hostId = getRepoExecutionHostId(repo)
    const previous = hosts.get(repo.connectionId)
    hosts.set(repo.connectionId, previous === undefined || previous === hostId ? hostId : null)
  }
  return hosts
}

export function createReferenceAgentIndex(
  runtime: ReferenceAgentSource,
  db: OrchestrationDb | null,
  sessions: AgentSessionRecordReader | null = readAgentSessionRecordStore() ??
    coldConversationReader(),
  workspaceKeys?: ReadonlySet<string>,
  connectionHosts?: ReadonlyMap<string, ExecutionHostId | null>
): ReferenceAgentIndex {
  const index = new Map<string, ReferenceAgentCandidate[]>()
  const nativePanes = new Set<string>()
  const append = (workspaceId: string, candidate: ReferenceAgentCandidate): void => {
    const key = composeWorktreeHostIdentity(candidate.hostId, workspaceId)
    const entries = index.get(key) ?? []
    entries.push(candidate)
    index.set(key, entries)
  }
  const visible = sessions?.getVisibleSessionTabIndex?.()
  let canonicalRecords: ReturnType<AgentSessionRecordReader['listRecords']> | undefined
  const canonicalStore = {
    listRecords: () => (canonicalRecords ??= readAgentSessionRecordStore()?.listRecords() ?? [])
  }
  for (const record of sessions?.listRecords() ?? []) {
    if (
      clearedInto(record) ||
      // Closed chat records outlive tabs and must not surface as workspace agents.
      (visible?.present && !visible.sessionIds.includes(record.sessionId)) ||
      (workspaceKeys &&
        !workspaceKeys.has(
          composeWorktreeHostIdentity(record.location.executionHostId, record.location.workspaceId)
        ))
    ) {
      continue
    }
    const paneKey = chatPaneKey(record.sessionId)
    nativePanes.add(
      JSON.stringify([record.location.executionHostId, record.location.workspaceId, paneKey])
    )
    const local = structuredWorkerHostScope(record.location) !== null
    const reachable =
      local && sessions
        ? structuredSessionMailReach(sessions, record, db, canonicalStore).kind === 'reachable'
        : false
    const liveness = local ? observeStructuredSession(record.sessionId).status : 'unverifiable'
    append(record.location.workspaceId, {
      hostId: record.location.executionHostId,
      agent: record.provider,
      paneKey,
      sessionId: record.sessionId,
      sessionIds: [
        record.sessionId,
        ...record.providerHandleChain.map(({ handle }) => handle.nativeId)
      ],
      liveness,
      // Cheapest first; the worker's custody is read only for a valid rest.
      ...(liveness === 'exited' &&
      reachable &&
      agentSessionRestValid(record) &&
      structuredSessionWorkerAsleep(record.sessionId, db)
        ? { agentAsleep: true as const }
        : {}),
      ...(reachable && isOrcaSessionId(record.sessionId)
        ? { mailbox: formatOrcaSessionAddress(record.sessionId) }
        : {})
    })
  }
  const providerSessions = new Map<string, AgentStatusIpcPayload[]>()
  for (const row of runtime.getAgentProviderSessionRows()) {
    if (row.providerSessionOnly || row.restoredUnconfirmed || !row.providerSession) {
      continue
    }
    const key = JSON.stringify([
      row.connectionId,
      row.paneKey,
      row.agentType,
      row.worktreeId,
      row.receivedAt
    ])
    const rows = providerSessions.get(key) ?? []
    rows.push(row)
    providerSessions.set(key, rows)
  }
  const latest = new Map<string, FleetAgentStatusEvidence>()
  for (const evidence of runtime.getOrchestrationFleetAgentStatusSnapshot()) {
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
  for (const { binding, activity, deliveredAt } of latest.values()) {
    if (!activity.worktreeId || !activity.agentType) {
      continue
    }
    const hostId = activity.connectionId
      ? connectionHosts?.has(activity.connectionId)
        ? connectionHosts.get(activity.connectionId)
        : toSshExecutionHostId(activity.connectionId)
      : LOCAL_EXECUTION_HOST_ID
    if (!hostId) {
      continue
    }
    if (
      workspaceKeys &&
      !workspaceKeys.has(composeWorktreeHostIdentity(hostId, activity.worktreeId))
    ) {
      continue
    }
    const paneIdentity = JSON.stringify([hostId, activity.worktreeId, activity.paneKey])
    if (nativePanes.has(paneIdentity)) {
      continue
    }
    const rows =
      providerSessions.get(
        JSON.stringify([
          activity.connectionId,
          activity.paneKey,
          activity.agentType,
          activity.worktreeId,
          deliveredAt
        ])
      ) ?? []
    const sessionIds = new Set(
      rows.map((row) => row.providerSession?.id).filter((id) => id !== undefined)
    )
    const sessionId = sessionIds.size === 1 ? [...sessionIds][0] : undefined
    const terminal = binding.kind === 'unresolved' ? undefined : binding.terminalHandle
    append(activity.worktreeId, {
      hostId,
      agent: activity.agentType,
      ...(terminal ? { paneKey: activity.paneKey } : {}),
      ...(sessionId && terminal ? { sessionIds: [sessionId] } : {}),
      liveness: terminal
        ? (runtime.getTerminalLivenessVerdict(terminal)?.status ?? 'unverifiable')
        : 'unverifiable',
      ...(terminal ? { terminal } : {}),
      ...(binding.kind === 'worker' ? { mailbox: `dispatch:${binding.dispatchId}` } : {})
    })
  }
  return index
}

function coldConversationReader(): AgentSessionRecordReader | null {
  const store = peekOpenedAgentSessionRecordStore()
  return store ? conversationRecordReader(store) : null
}
