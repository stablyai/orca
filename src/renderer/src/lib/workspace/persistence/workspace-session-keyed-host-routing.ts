import type { SessionRelevantField } from './workspace-session'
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
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { isTeammateViewHostId } from '../../../../../shared/workspace/identity/teammate-view-owner-name'
import type {
  AcknowledgedWorkspaceSessionEntries,
  WorkspaceSessionFieldEntries
} from './workspace-session-acknowledged-entries'
import type { HostPersistenceState, HostSessionRouting } from './workspace-session-host-persistence'
import type { WorkspaceSessionKeyedWrite } from './workspace-session-keyed-write'
import { isSkippedMainOwnedPartition } from './secondary-window-session-patch'
import {
  keyedInputOutputFields,
  LAST_KNOWN_RELAY_PTY_KEYED_FIELD,
  PTY_IDS_BY_TAB_KEYED_FIELD,
  SLEEPING_AGENTS_KEYED_FIELD,
  TERMINAL_LAYOUTS_KEYED_FIELD
} from './workspace-session-keyed-scopes'
import { TERMINAL_TITLE_SCOPE } from './workspace-session-title-partitions'
import { worktreeIdForTerminalLayoutTab } from './main-owned-terminal-layout-keyed'
import {
  applyKeyedTerminalPresence,
  isEmptyContainerHost
} from './workspace-session-keyed-terminal-presence'

function isParkedContestedEntry(
  state: HostPersistenceState,
  field: string,
  entryKey: string
): boolean {
  return Object.values(state.contestedHostWorkspaceSessions ?? {}).some((slice) => {
    const parkedFields: Record<string, unknown> = slice ?? {}
    const parked = parkedFields[field]
    return isWorkspaceSessionRecord(parked) && Object.hasOwn(parked, entryKey)
  })
}

function isContestedWorkspace(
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
  return isParkedContestedEntry(state, field, entryKey)
}

function isTabKeyedSessionField(field: string): boolean {
  return (
    field === TERMINAL_LAYOUTS_KEYED_FIELD ||
    field === 'localOnlyScrollbackByTabId' ||
    field === 'remoteSessionIdsByTabId'
  )
}

/** Removed entries of these fields name no workspace any more; route them to the hosts holding them. */
function routesRemovalsByAcknowledgedHost(field: string): boolean {
  return isTabKeyedSessionField(field) || field === SLEEPING_AGENTS_KEYED_FIELD
}

function resolveKeyedEntryOwner(
  field: string,
  key: string,
  state: HostPersistenceState,
  hostIdByWorktreeId: (worktreeId: string) => ExecutionHostId,
  value?: unknown
): { hostId: ExecutionHostId; worktreeId: string } | null {
  if (field === SLEEPING_AGENTS_KEYED_FIELD) {
    // The whole split routes sleeping-agent records by their own workspace.
    const worktreeId = isWorkspaceSessionRecord(value) ? value.worktreeId : undefined
    return typeof worktreeId === 'string'
      ? { hostId: hostIdByWorktreeId(worktreeId), worktreeId }
      : null
  }
  if (isTabKeyedSessionField(field)) {
    const worktreeId = worktreeIdForTerminalLayoutTab(state, key)
    if (!worktreeId) {
      return null
    }
    return { hostId: hostIdByWorktreeId(worktreeId), worktreeId }
  }
  if (field === 'lastVisitedAtByWorktreeId' && isWorktreeHostIdentity(key)) {
    return {
      hostId: parseExecutionHostId(key.slice(0, key.indexOf('|')))?.id ?? LOCAL_EXECUTION_HOST_ID,
      worktreeId: key
    }
  }
  return { hostId: hostIdByWorktreeId(key), worktreeId: key }
}

export type RoutedKeyedWrite = {
  entriesByHost: Map<ExecutionHostId, WorkspaceSessionFieldEntries>
  removalsByHost: Map<ExecutionHostId, Record<string, string[]>>
  fieldsByHost: Map<ExecutionHostId, WorkspaceSessionPatch>
  touchedHosts: Set<ExecutionHostId>
  hostInputs: Map<ExecutionHostId, Set<string>>
  sawSkippedMainOwned: boolean
}

export function routeKeyedWriteByHost(args: {
  built: WorkspaceSessionKeyedWrite
  fields: readonly SessionRelevantField[]
  state: HostPersistenceState
  routing: HostSessionRouting
  hostIdByWorktreeId: (worktreeId: string) => ExecutionHostId
  acknowledged: AcknowledgedWorkspaceSessionEntries
  settledHostIds: ReadonlySet<ExecutionHostId> | null
}): RoutedKeyedWrite | null {
  const { built, fields, state, routing, hostIdByWorktreeId, acknowledged, settledHostIds } = args
  const entriesByHost = new Map<ExecutionHostId, WorkspaceSessionFieldEntries>()
  const removalsByHost = new Map<ExecutionHostId, Record<string, string[]>>()
  const fieldsByHost = new Map<ExecutionHostId, WorkspaceSessionPatch>()
  const touchedHosts = new Set<ExecutionHostId>()
  const hostInputs = new Map<ExecutionHostId, Set<string>>()
  let sawSkippedMainOwned = false

  const recordHostInput = (hostId: ExecutionHostId, input: string): void => {
    let set = hostInputs.get(hostId)
    if (!set) {
      set = new Set()
      hostInputs.set(hostId, set)
    }
    set.add(input)
  }

  const recordHostInputsForOutputField = (hostId: ExecutionHostId, outputField: string): void => {
    for (const input of fields) {
      if (keyedInputOutputFields(input)?.includes(outputField)) {
        recordHostInput(hostId, input)
      }
    }
  }

  for (const [field, values] of Object.entries(built.entries ?? {})) {
    if (!values) {
      continue
    }
    for (const [key, value] of Object.entries(values)) {
      const owner = resolveKeyedEntryOwner(field, key, state, hostIdByWorktreeId, value)
      if (!owner) {
        return null
      }
      const { hostId, worktreeId } = owner
      if (
        field === SLEEPING_AGENTS_KEYED_FIELD &&
        acknowledged.hostsHoldingKey(field, key).some((holder) => holder !== hostId)
      ) {
        // A record that moved partitions needs the whole split to drop it from its old host.
        return null
      }
      if (isSkippedMainOwnedPartition(hostId)) {
        sawSkippedMainOwned = true
        continue
      }
      if (
        isTeammateViewHostId(hostId) ||
        (!ORCA_LAYOUT_OWNER_IS_MAIN && !settledHostIds!.has(hostId)) ||
        isContestedWorkspace(state, routing, field, worktreeId, key)
      ) {
        return null
      }
      let hostEntries = entriesByHost.get(hostId)
      if (!hostEntries) {
        hostEntries = {}
        entriesByHost.set(hostId, hostEntries)
      }
      ;(hostEntries[field] ??= {})[key] = value
      touchedHosts.add(hostId)
      if (ORCA_LAYOUT_OWNER_IS_MAIN) {
        recordHostInputsForOutputField(hostId, field)
      }
    }
  }

  for (const [field, keys] of Object.entries(built.removals ?? {})) {
    for (const key of keys) {
      const owner = resolveKeyedEntryOwner(field, key, state, hostIdByWorktreeId)
      if (!owner) {
        if (ORCA_LAYOUT_OWNER_IS_MAIN && routesRemovalsByAcknowledgedHost(field)) {
          if (isParkedContestedEntry(state, field, key)) {
            return null
          }
          for (const hostId of acknowledged.hostsHoldingKey(field, key)) {
            if (isSkippedMainOwnedPartition(hostId)) {
              sawSkippedMainOwned = true
              continue
            }
            if (isTeammateViewHostId(hostId)) {
              return null
            }
            let hostRemovals = removalsByHost.get(hostId)
            if (!hostRemovals) {
              hostRemovals = {}
              removalsByHost.set(hostId, hostRemovals)
            }
            ;(hostRemovals[field] ??= []).push(key)
            touchedHosts.add(hostId)
            recordHostInputsForOutputField(hostId, field)
          }
          continue
        }
        return null
      }
      const { hostId, worktreeId } = owner
      if (isSkippedMainOwnedPartition(hostId)) {
        sawSkippedMainOwned = true
        continue
      }
      if (
        isTeammateViewHostId(hostId) ||
        (!ORCA_LAYOUT_OWNER_IS_MAIN && !settledHostIds!.has(hostId)) ||
        isContestedWorkspace(state, routing, field, worktreeId, key)
      ) {
        return null
      }
      let hostRemovals = removalsByHost.get(hostId)
      if (!hostRemovals) {
        hostRemovals = {}
        removalsByHost.set(hostId, hostRemovals)
      }
      ;(hostRemovals[field] ??= []).push(key)
      touchedHosts.add(hostId)
      if (ORCA_LAYOUT_OWNER_IS_MAIN) {
        recordHostInputsForOutputField(hostId, field)
      }
    }
  }

  if (ORCA_LAYOUT_OWNER_IS_MAIN && built.terminalPresence) {
    const presenceInputs = fields.filter(
      (input) =>
        input === TERMINAL_TITLE_SCOPE ||
        input === PTY_IDS_BY_TAB_KEYED_FIELD ||
        input === LAST_KNOWN_RELAY_PTY_KEYED_FIELD
    )
    const ok = applyKeyedTerminalPresence({
      state,
      routing,
      hostIdByWorktreeId,
      acknowledged,
      terminalPresence: built.terminalPresence,
      entriesByHost,
      removalsByHost,
      fieldsByHost,
      touchedHosts,
      recordHostInput,
      presenceInputs,
      isContested: (field, worktreeId, entryKey) =>
        isContestedWorkspace(state, routing, field, worktreeId, entryKey)
    })
    if (!ok) {
      return null
    }
  }

  if (built.fields && Object.keys(built.fields).length > 0) {
    touchedHosts.add(LOCAL_EXECUTION_HOST_ID)
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      for (const field of Object.keys(built.fields)) {
        recordHostInputsForOutputField(LOCAL_EXECUTION_HOST_ID, field)
      }
    }
  }

  return {
    entriesByHost,
    removalsByHost,
    fieldsByHost,
    touchedHosts,
    hostInputs,
    sawSkippedMainOwned
  }
}

/** True when a non-empty-container host would lose its last entry of a field (whole split omits it; #23914). */
export function emptiesNonContainerHostField(
  state: HostPersistenceState,
  acknowledged: AcknowledgedWorkspaceSessionEntries,
  hostId: ExecutionHostId,
  hostEntries: WorkspaceSessionFieldEntries | undefined,
  hostRemovals: Record<string, string[]> | undefined
): boolean {
  if (!hostRemovals || isEmptyContainerHost(state, hostId)) {
    return false
  }
  for (const [field, removeKeys] of Object.entries(hostRemovals)) {
    const prev = acknowledged.acknowledgedField(hostId, field)
    if (!isWorkspaceSessionRecord(prev)) {
      continue
    }
    const setEntries = hostEntries?.[field]
    if (setEntries && Object.keys(setEntries).length > 0) {
      continue
    }
    const removeSet = new Set(removeKeys)
    if (!Object.keys(prev).some((key) => !removeSet.has(key))) {
      return true
    }
  }
  return false
}
