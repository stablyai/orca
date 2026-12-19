import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { rebasePathInsideRoot } from '../../../../shared/file-access/cross-platform-path'
import type {
  AgentSessionRecord,
  AgentSessionWorkspaceKind
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  type AgentSessionConversationKeyIndexes,
  workspaceConversationKeys
} from './agent-session-conversation-key-index'
import type { AgentSessionStoreState } from './agent-session-store-state'

export type AgentSessionLaunchDirectoryRebase = {
  fromRoot: string
  toRoot: string
}

export type AgentSessionWorkspaceRekey = {
  fromWorkspaceId: string
  toWorkspaceId: string
  toWorkspaceKind: AgentSessionWorkspaceKind
  executionHostId?: ExecutionHostId
  toWslDistro?: string | null
  rebaseLaunchDirectory?: AgentSessionLaunchDirectoryRebase
}

export type AgentSessionWorkspaceRekeyApplied = {
  sessionId: string
  fromWorkspaceId: string
  toWorkspaceId: string
}

function rebasedRecordLaunchDirectory(
  launchDirectory: string | undefined,
  rebase: AgentSessionLaunchDirectoryRebase | undefined
): string | null {
  if (!launchDirectory || !rebase) {
    return null
  }
  const rebased = rebasePathInsideRoot(launchDirectory, rebase.fromRoot, rebase.toRoot)
  return rebased !== null && rebased !== launchDirectory ? rebased : null
}

function isEffectiveRekeyEntry(entry: AgentSessionWorkspaceRekey): boolean {
  return entry.fromWorkspaceId !== entry.toWorkspaceId || entry.rebaseLaunchDirectory !== undefined
}

export function matchesAgentSessionWorkspaceRekey(
  record: Pick<AgentSessionRecord, 'location' | 'launchDirectory'>,
  entry: AgentSessionWorkspaceRekey
): boolean {
  if (
    record.location.workspaceId !== entry.fromWorkspaceId ||
    (entry.executionHostId !== undefined &&
      record.location.executionHostId !== entry.executionHostId)
  ) {
    return false
  }
  return (
    entry.fromWorkspaceId !== entry.toWorkspaceId ||
    rebasedRecordLaunchDirectory(record.launchDirectory, entry.rebaseLaunchDirectory) !== null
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
    if (!isEffectiveRekeyEntry(entry)) {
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
    if (!isEffectiveRekeyEntry(entry)) {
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
    const rebasedLaunch = rebasedRecordLaunchDirectory(
      record.launchDirectory,
      target.rebaseLaunchDirectory
    )
    records.set(sessionId, {
      ...record,
      location: {
        ...record.location,
        workspaceId: target.toWorkspaceId,
        workspaceKind: target.toWorkspaceKind,
        ...(target.toWslDistro !== undefined ? { wslDistro: target.toWslDistro } : {})
      },
      ...(rebasedLaunch !== null ? { launchDirectory: rebasedLaunch } : {})
    })
    applied.push({
      sessionId,
      fromWorkspaceId: target.fromWorkspaceId,
      toWorkspaceId: target.toWorkspaceId
    })
  }
  return applied
}
