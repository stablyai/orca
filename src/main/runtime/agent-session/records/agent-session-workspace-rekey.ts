import { rebasePathInsideRoot } from '../../../../shared/file-access/cross-platform-path'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type {
  AgentSessionRecord,
  AgentSessionWorkspaceKind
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
}

export type AgentSessionWorkspaceRekeyApplied = {
  sessionId: string
  fromWorkspaceId: string
  toWorkspaceId: string
}

export function matchesAgentSessionWorkspaceRekey(
  record: Pick<AgentSessionRecord, 'location'>,
  entry: AgentSessionWorkspaceRekey
): boolean {
  return (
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

function rebaseLaunchDirectory(
  directory: string,
  target: AgentSessionWorkspaceRekey,
  aliases: readonly AgentSessionWorkspaceRekey[]
): string | null {
  const to = splitWorktreeIdForFilesystem(target.toWorkspaceId)
  const from = splitWorktreeIdForFilesystem(target.fromWorkspaceId)
  if (!from || !to || from.repoId !== to.repoId) {
    return null
  }
  const direct = rebasePathInsideRoot(directory, from.worktreePath, to.worktreePath)
  if (direct) {
    return direct
  }
  // The provider may have recorded the physical path for a workspace opened via a symlink.
  for (const alias of aliases) {
    if (alias === target || alias.executionHostId !== target.executionHostId) {
      continue
    }
    const source = splitWorktreeIdForFilesystem(alias.fromWorkspaceId)
    if (source?.repoId === to.repoId) {
      const rebased = rebasePathInsideRoot(directory, source.worktreePath, to.worktreePath)
      if (rebased) {
        return rebased
      }
    }
  }
  return null
}

export function rekeyAgentSessionRecordWorkspaces(
  records: Map<string, AgentSessionRecord>,
  rekeys: readonly AgentSessionWorkspaceRekey[]
): AgentSessionWorkspaceRekeyApplied[] {
  if (rekeys.length === 0) {
    return []
  }
  const byFromId = new Map<string, AgentSessionWorkspaceRekey[]>()
  const byDestination = new Map<string, AgentSessionWorkspaceRekey[]>()
  for (const entry of rekeys) {
    if (entry.fromWorkspaceId === entry.toWorkspaceId) {
      continue
    }
    const aliases = byDestination.get(entry.toWorkspaceId) ?? []
    aliases.push(entry)
    byDestination.set(entry.toWorkspaceId, aliases)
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
    const launchDirectory =
      record.launchDirectory &&
      rebaseLaunchDirectory(
        record.launchDirectory,
        target,
        byDestination.get(target.toWorkspaceId) ?? []
      )
    records.set(sessionId, {
      ...record,
      ...(launchDirectory ? { launchDirectory } : {}),
      location: {
        ...record.location,
        workspaceId: target.toWorkspaceId,
        workspaceKind: target.toWorkspaceKind,
        ...(target.toWslDistro !== undefined ? { wslDistro: target.toWslDistro } : {})
      }
    })
    applied.push({
      sessionId,
      fromWorkspaceId: target.fromWorkspaceId,
      toWorkspaceId: target.toWorkspaceId
    })
  }
  return applied
}
