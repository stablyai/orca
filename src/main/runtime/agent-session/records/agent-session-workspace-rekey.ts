import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type {
  AgentSessionRecord,
  AgentSessionWorkspaceKind
} from '../../../../shared/agent-session/lifecycle/agent-session-record'

export type AgentSessionWorkspaceRekey = {
  fromWorkspaceId: string
  toWorkspaceId: string
  toWorkspaceKind: AgentSessionWorkspaceKind
  executionHostId?: ExecutionHostId
  toWslDistro?: string | null
}

export function rekeyAgentSessionRecordWorkspaces(
  records: Map<string, AgentSessionRecord>,
  rekeys: readonly AgentSessionWorkspaceRekey[]
): string[] {
  if (rekeys.length === 0) {
    return []
  }
  const byFromId = new Map<string, AgentSessionWorkspaceRekey>()
  for (const entry of rekeys) {
    if (entry.fromWorkspaceId !== entry.toWorkspaceId) {
      byFromId.set(entry.fromWorkspaceId, entry)
    }
  }
  if (byFromId.size === 0) {
    return []
  }
  const updated: string[] = []
  for (const [sessionId, record] of records) {
    const target = byFromId.get(record.location.workspaceId)
    if (!target) {
      continue
    }
    if (
      target.executionHostId !== undefined &&
      record.location.executionHostId !== target.executionHostId
    ) {
      continue
    }
    records.set(sessionId, {
      ...record,
      location: {
        ...record.location,
        workspaceId: target.toWorkspaceId,
        workspaceKind: target.toWorkspaceKind,
        ...(target.toWslDistro !== undefined ? { wslDistro: target.toWslDistro } : {})
      }
    })
    updated.push(sessionId)
  }
  return updated
}
