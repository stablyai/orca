import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { acquiredAgentSessionAccount } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { agentSessionLeaseIsReleased } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import {
  agentSessionScopeKey,
  type AgentSessionRecord,
  type AgentSessionWorkspaceKind
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  type AgentSessionConversationKeyIndexes,
  workspaceConversationKeys
} from './agent-session-conversation-key-index'
import type { AgentSessionStoreState } from './agent-session-store-state'

export type AgentSessionWorkspaceRekey = {
  fromWorkspaceId: string
  toWorkspaceId: string
  toWorkspaceKind: AgentSessionWorkspaceKind
  executionHostId?: ExecutionHostId
  toWslDistro?: string | null
  selfMove?: { sessionId: string; fence: number; at: number }
}

export type AgentSessionWorkspaceRekeyApplied = {
  sessionId: string
  fromWorkspaceId: string
  toWorkspaceId: string
}

export function matchesAgentSessionWorkspaceRekey(
  record: Pick<AgentSessionRecord, 'location' | 'sessionId' | 'lease'>,
  entry: AgentSessionWorkspaceRekey
): boolean {
  return (
    (!entry.selfMove ||
      (entry.selfMove.sessionId === record.sessionId &&
        entry.selfMove.fence === record.lease.runtimeFence &&
        agentSessionLeaseIsReleased(record.lease))) &&
    entry.fromWorkspaceId !== entry.toWorkspaceId &&
    record.location.workspaceId === entry.fromWorkspaceId &&
    (entry.executionHostId === undefined ||
      record.location.executionHostId === entry.executionHostId)
  )
}

export function collectWorkspaceRekeySessionIds(
  state: AgentSessionStoreState,
  keyIndexes: AgentSessionConversationKeyIndexes,
  rekeys: readonly AgentSessionWorkspaceRekey[]
): string[] {
  const sessionIds = new Set<string>()
  const index = keyIndexes.get(state, workspaceConversationKeys)
  for (const entry of rekeys) {
    if (entry.fromWorkspaceId === entry.toWorkspaceId) {
      continue
    }
    for (const id of index.sessionIds(entry.fromWorkspaceId)) {
      const record = state.records.get(id)
      if (record && matchesAgentSessionWorkspaceRekey(record, entry)) {
        sessionIds.add(id)
      }
    }
  }
  return [...sessionIds]
}

export function hasLocalFolderWorkspaceRecords(
  state: AgentSessionStoreState,
  keyIndexes: AgentSessionConversationKeyIndexes,
  workspaceId: string
): boolean {
  const index = keyIndexes.get(state, workspaceConversationKeys)
  for (const id of index.sessionIds(workspaceId)) {
    const record = state.records.get(id)
    if (
      record?.location.workspaceId === workspaceId &&
      record.location.workspaceId.startsWith('folder:') &&
      record.location.executionHostId === LOCAL_EXECUTION_HOST_ID
    ) {
      return true
    }
  }
  return false
}

export function rekeyAgentSessionRecordWorkspaces(
  records: Map<string, AgentSessionRecord>,
  rekeys: readonly AgentSessionWorkspaceRekey[]
): AgentSessionWorkspaceRekeyApplied[] {
  if (rekeys.length === 0) {
    return []
  }
  const byFromId = new Map<string, AgentSessionWorkspaceRekey[]>()
  for (const entry of rekeys) {
    if (entry.fromWorkspaceId === entry.toWorkspaceId) {
      continue
    }
    const list = byFromId.get(entry.fromWorkspaceId)
    if (list) {
      list.push(entry)
    } else {
      byFromId.set(entry.fromWorkspaceId, [entry])
    }
  }
  if (byFromId.size === 0) {
    return []
  }
  const applied: AgentSessionWorkspaceRekeyApplied[] = []
  for (const [sessionId, record] of records) {
    const candidates = byFromId.get(record.location.workspaceId)
    const target = candidates?.find((entry) => matchesAgentSessionWorkspaceRekey(record, entry))
    if (!target) {
      continue
    }
    const location = {
      ...record.location,
      workspaceId: target.toWorkspaceId,
      workspaceKind: target.toWorkspaceKind,
      ...(target.toWslDistro !== undefined ? { wslDistro: target.toWslDistro } : {})
    }
    const next = { ...record, location }
    if (target.selfMove) {
      delete next.launchDirectory
      next.updatedAt = target.selfMove.at
      const account = acquiredAgentSessionAccount(record)
      if (account) {
        next.acquiredAccount = { ...account, scope: agentSessionScopeKey(location) }
      }
    }
    records.set(sessionId, next)
    applied.push({
      sessionId,
      fromWorkspaceId: target.fromWorkspaceId,
      toWorkspaceId: target.toWorkspaceId
    })
  }
  return applied
}
