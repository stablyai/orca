import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { isWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { normalizeWorkspaceSessionKeyToWorkspaceId as normalizeWorkspaceSessionKeyToWorktreeId } from '../../../../../shared/workspace/identity/workspace-scope'
import { contestedPartitionHosts } from '../../../../../shared/workspace-session/workspace-session-contested-primary-host'
import { isWorkspaceSessionRecord } from '../../../../../shared/workspace-session/workspace-session-host-records'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { nonLocalHostSessionEntries } from './workspace-session-host-split'
import {
  splitWorkspaceSessionPatchForWrite,
  type HostPersistenceState,
  type HostSessionRouting
} from './workspace-session-host-persistence'
import type { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import {
  isSkippedMainOwnedPartition,
  withoutNonLocalMainOwnedGlobals
} from './secondary-window-session-patch'
import {
  SLEEPING_AGENTS_KEYED_FIELD,
  TERMINAL_LAYOUTS_KEYED_FIELD
} from './workspace-session-keyed-scopes'
import { worktreeIdForTerminalLayoutTab } from './main-owned-terminal-layout-keyed'
export function isContestedWorkspace(
  state: HostPersistenceState,
  routing: HostSessionRouting,
  field: string,
  worktreeId: string,
  entryKey = worktreeId
): boolean {
  const rawWorktreeId = normalizeWorkspaceSessionKeyToWorktreeId(worktreeId)
  if (contestedPartitionHosts(routing.claims.get(rawWorktreeId) ?? []).length > 1) {
    return true
  }
  return Object.values(state.contestedHostWorkspaceSessions ?? {}).some((slice) => {
    const parkedFields: Record<string, unknown> = slice ?? {}
    const parked = parkedFields[field]
    return isWorkspaceSessionRecord(parked) && Object.hasOwn(parked, entryKey)
  })
}

function sleepingRecordWorktreeId(value: unknown): string | undefined {
  const worktreeId = isWorkspaceSessionRecord(value) ? value.worktreeId : undefined
  return typeof worktreeId === 'string' ? worktreeId : undefined
}

export function resolveKeyedEntryOwner(
  field: string,
  key: string,
  state: HostPersistenceState,
  hostIdByWorktreeId: (worktreeId: string) => ExecutionHostId,
  acknowledged?: AcknowledgedWorkspaceSessionEntries,
  value?: unknown
): { hostId: ExecutionHostId; worktreeId: string } | null {
  if (field === TERMINAL_LAYOUTS_KEYED_FIELD || field === SLEEPING_AGENTS_KEYED_FIELD) {
    const worktreeId =
      field === SLEEPING_AGENTS_KEYED_FIELD
        ? sleepingRecordWorktreeId(value)
        : worktreeIdForTerminalLayoutTab(state, key)
    if (worktreeId) {
      return { hostId: hostIdByWorktreeId(worktreeId), worktreeId }
    }
    // A removed tab or record has no workspace left: it goes to the one host main holds it on.
    const holders = acknowledged?.hostsHoldingKey(field, key) ?? []
    return holders.length === 1 ? { hostId: holders[0]!, worktreeId: key } : null
  }
  if (field === 'lastVisitedAtByWorktreeId' && isWorktreeHostIdentity(key)) {
    return {
      hostId: parseExecutionHostId(key.slice(0, key.indexOf('|')))?.id ?? LOCAL_EXECUTION_HOST_ID,
      worktreeId: key
    }
  }
  return { hostId: hostIdByWorktreeId(key), worktreeId: key }
}

// Split exactly as the whole write splits these fields, so each host's diff matches it.
export function splitTerminalPresence(
  presence: WorkspaceSessionPatch,
  state: HostPersistenceState,
  routing: HostSessionRouting
): Map<ExecutionHostId, WorkspaceSessionPatch> {
  const slices = splitWorkspaceSessionPatchForWrite(presence, state, routing)
  const local = slices[LOCAL_EXECUTION_HOST_ID]
  const byHost = new Map<ExecutionHostId, WorkspaceSessionPatch>(
    local ? [[LOCAL_EXECUTION_HOST_ID, local]] : []
  )
  for (const [hostId, slice] of nonLocalHostSessionEntries(slices)) {
    byHost.set(hostId, withoutNonLocalMainOwnedGlobals(slice))
  }
  for (const [hostId, slice] of byHost) {
    if (Object.keys(slice).length === 0 || isSkippedMainOwnedPartition(hostId)) {
      byHost.delete(hostId)
    }
  }
  return byHost
}
