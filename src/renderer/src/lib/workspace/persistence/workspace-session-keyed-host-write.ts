import type { SessionRelevantField } from './workspace-session'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { isWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { withoutRedundantGlobalFields } from '../../../../../shared/workspace-session/workspace-session-host-field-ownership'
import { normalizeWorkspaceSessionKeyToWorkspaceId as normalizeWorkspaceSessionKeyToWorktreeId } from '../../../../../shared/workspace/identity/workspace-scope'
import { contestedPartitionHosts } from '../../../../../shared/workspace-session/workspace-session-contested-primary-host'
import { isWorkspaceSessionRecord } from '../../../../../shared/workspace-session/workspace-session-host-records'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  buildHostSessionRouting,
  type HostPersistenceState,
  type HostSessionRouting,
  type SessionApi
} from './workspace-session-host-persistence'
import {
  isEmptyEntriesPatch,
  sendHostEntries,
  type CarriedRelayStatus
} from './workspace-session-host-entries-write'
import { settleSessionWrites, type SessionWriteOutcome } from './desktop-relay-write-plan'
import type {
  AcknowledgedWorkspaceSessionEntries,
  WorkspaceSessionEntriesDiff,
  WorkspaceSessionFieldEntries
} from './workspace-session-acknowledged-entries'
import type { WorkspaceSessionKeyedWrite } from './workspace-session-keyed-write'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { recordLayoutFallback } from '../../../../../shared/workspace-layout/layout-fallback-counters'
import type { WindowViewRecord } from '../../../../../shared/workspace-layout/persistence/window-view-record'
import {
  hasWindowLayoutCopy,
  keyedEntriesWithMainOwnedView,
  mainOwnsLayoutOf
} from './main-owned-session-saves'
import { routingTeammateViews } from './workspace-session-view-routing'
import { isTeammateViewHostId } from '../../../../../shared/workspace/identity/teammate-view-owner-name'
import {
  completeSecondarySelectionFields,
  isSkippedMainOwnedPartition
} from './secondary-window-session-patch'
import { TERMINAL_LAYOUTS_KEYED_FIELD } from './workspace-session-keyed-scopes'
import { worktreeIdForTerminalLayoutTab } from './main-owned-terminal-layout-keyed'
import { verifyKeyedSessionWriteOracle } from './workspace-session-keyed-write-oracle'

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
  return Object.values(state.contestedHostWorkspaceSessions ?? {}).some((slice) => {
    const parkedFields: Record<string, unknown> = slice ?? {}
    const parked = parkedFields[field]
    return isWorkspaceSessionRecord(parked) && Object.hasOwn(parked, entryKey)
  })
}

function resolveKeyedEntryOwner(
  field: string,
  key: string,
  state: HostPersistenceState,
  hostIdByWorktreeId: (worktreeId: string) => ExecutionHostId
): { hostId: ExecutionHostId; worktreeId: string } | null {
  if (field === TERMINAL_LAYOUTS_KEYED_FIELD) {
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

const declineKeyedWrite = (): null => {
  recordLayoutFallback('renderer_save.keyed_write_declined')
  return null
}

function onlySkippedMainOwnedHosts(
  built: WorkspaceSessionKeyedWrite,
  state: HostPersistenceState,
  hostIdByWorktreeId: (worktreeId: string) => ExecutionHostId
): boolean {
  if (built.fields && Object.keys(built.fields).length > 0) {
    return false
  }
  for (const [field, values] of Object.entries(built.entries ?? {})) {
    if (!values) {
      continue
    }
    for (const key of Object.keys(values)) {
      const owner = resolveKeyedEntryOwner(field, key, state, hostIdByWorktreeId)
      if (!owner || !isSkippedMainOwnedPartition(owner.hostId)) {
        return false
      }
    }
  }
  for (const [field, keys] of Object.entries(built.removals ?? {})) {
    for (const key of keys) {
      const owner = resolveKeyedEntryOwner(field, key, state, hostIdByWorktreeId)
      if (!owner || !isSkippedMainOwnedPartition(owner.hostId)) {
        return false
      }
    }
  }
  return true
}

export function patchWorkspaceSessionEntriesByHost(
  api: SessionApi,
  fields: readonly SessionRelevantField[],
  build: () => WorkspaceSessionKeyedWrite | null,
  state: HostPersistenceState,
  acknowledged: AcknowledgedWorkspaceSessionEntries
): Promise<SessionWriteOutcome | void> | null {
  const { patchEntries } = api
  if (!patchEntries) {
    return declineKeyedWrite()
  }
  const routing = buildHostSessionRouting(state, true)
  const hostIdByWorktreeId = routingTeammateViews(routing.hostIdByWorktreeId)
  const hostIds = acknowledged.settledHosts(routing, fields)
  if (!hostIds) {
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      const built = build()
      if (built && onlySkippedMainOwnedHosts(built, state, hostIdByWorktreeId)) {
        return Promise.resolve(undefined)
      }
    }
    return declineKeyedWrite()
  }
  const built = build()
  if (!built) {
    return declineKeyedWrite()
  }
  const globalFields = built.fields
  const hasGlobals = Boolean(globalFields && Object.keys(globalFields).length > 0)
  const entriesByHost = new Map<ExecutionHostId, WorkspaceSessionFieldEntries>()
  const removalsByHost = new Map<ExecutionHostId, Record<string, string[]>>()
  const touchedHosts = new Set<ExecutionHostId>()

  for (const [field, values] of Object.entries(built.entries ?? {})) {
    if (!values) {
      continue
    }
    for (const [key, value] of Object.entries(values)) {
      const owner = resolveKeyedEntryOwner(field, key, state, hostIdByWorktreeId)
      if (!owner) {
        return declineKeyedWrite()
      }
      const { hostId, worktreeId } = owner
      if (isSkippedMainOwnedPartition(hostId)) {
        continue
      }
      if (
        isTeammateViewHostId(hostId) ||
        !hostIds.has(hostId) ||
        isContestedWorkspace(state, routing, field, worktreeId, key)
      ) {
        return declineKeyedWrite()
      }
      let hostEntries = entriesByHost.get(hostId)
      if (!hostEntries) {
        hostEntries = {}
        entriesByHost.set(hostId, hostEntries)
      }
      ;(hostEntries[field] ??= {})[key] = value
      touchedHosts.add(hostId)
    }
  }
  for (const [field, keys] of Object.entries(built.removals ?? {})) {
    for (const key of keys) {
      const owner = resolveKeyedEntryOwner(field, key, state, hostIdByWorktreeId)
      if (!owner) {
        return declineKeyedWrite()
      }
      const { hostId, worktreeId } = owner
      if (isSkippedMainOwnedPartition(hostId)) {
        continue
      }
      if (
        isTeammateViewHostId(hostId) ||
        !hostIds.has(hostId) ||
        isContestedWorkspace(state, routing, field, worktreeId, key)
      ) {
        return declineKeyedWrite()
      }
      let hostRemovals = removalsByHost.get(hostId)
      if (!hostRemovals) {
        hostRemovals = {}
        removalsByHost.set(hostId, hostRemovals)
      }
      ;(hostRemovals[field] ??= []).push(key)
      touchedHosts.add(hostId)
    }
  }
  if (hasGlobals) {
    touchedHosts.add(LOCAL_EXECUTION_HOST_ID)
  }

  // Under main-owned layout, `local` carries global focus/history/close-intent fields once (matching
  // `withoutNonLocalMainOwnedGlobals` in the whole path). Switch-off never enters keyed globals.
  const nonLocalGlobals: WorkspaceSessionPatch | undefined =
    hasGlobals && !ORCA_LAYOUT_OWNER_IS_MAIN
      ? withoutRedundantGlobalFields(globalFields!, globalFields!)
      : undefined

  // Switch-on skips untouched partitions entirely; switch-off preserves empty saves for unchanged-save handling.
  const targetHosts: ExecutionHostId[] = ORCA_LAYOUT_OWNER_IS_MAIN
    ? [...touchedHosts]
    : hasGlobals && entriesByHost.size === 0 && removalsByHost.size === 0
      ? [LOCAL_EXECUTION_HOST_ID]
      : [...hostIds]

  const diffs: [ExecutionHostId, WorkspaceSessionEntriesDiff][] = []
  for (const hostId of targetHosts) {
    if (ORCA_LAYOUT_OWNER_IS_MAIN && mainOwnsLayoutOf(hostId) && !hasWindowLayoutCopy(hostId)) {
      return declineKeyedWrite()
    }
    const hostGlobals =
      hostId === LOCAL_EXECUTION_HOST_ID
        ? globalFields
        : nonLocalGlobals && Object.keys(nonLocalGlobals).length > 0
          ? nonLocalGlobals
          : undefined
    const diff = acknowledged.diffEntries(
      hostId,
      entriesByHost.get(hostId) ?? {},
      removalsByHost.get(hostId),
      hostGlobals
    )
    if (!diff) {
      return declineKeyedWrite()
    }
    if (hostId === LOCAL_EXECUTION_HOST_ID && ORCA_LAYOUT_OWNER_IS_MAIN) {
      completeSecondarySelectionFields(diff.patch, state)
    }
    diffs.push([hostId, diff])
  }

  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
    verifyKeyedSessionWriteOracle(state, fields, acknowledged, routing, diffs)
  }

  type PreparedKeyedWrite = {
    hostId: ExecutionHostId
    diff: WorkspaceSessionEntriesDiff
    view?: WindowViewRecord
    hadChanges: boolean
  }
  const prepared: PreparedKeyedWrite[] = []
  for (const [hostId, diff] of diffs) {
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      if (isEmptyEntriesPatch(diff.patch)) {
        diff.acknowledge()
        continue
      }
      const mapped = keyedEntriesWithMainOwnedView(hostId, diff.patch, {
        hasResentKeys: diff.hasResentKeys
      })
      if (!mapped) {
        return declineKeyedWrite()
      }
      if (isEmptyEntriesPatch(mapped.patch) && !mapped.view) {
        diff.acknowledge()
        continue
      }
      prepared.push({
        hostId,
        diff: { ...diff, patch: mapped.patch },
        view: mapped.view,
        hadChanges: !isEmptyEntriesPatch(diff.patch) || Boolean(mapped.view)
      })
      continue
    }
    prepared.push({
      hostId,
      diff,
      hadChanges: !isEmptyEntriesPatch(diff.patch)
    })
  }
  if (prepared.length === 0) {
    return Promise.resolve(undefined)
  }
  let skipped = false
  const writes: Promise<CarriedRelayStatus | void>[] = prepared.map(
    ({ hostId, diff, view, hadChanges }) =>
      sendHostEntries(patchEntries, diff, hostId, acknowledged, undefined, view, () => {
        skipped ||= hadChanges
      })
  )
  return settleSessionWrites(writes, null).then(() =>
    skipped ? { pendingFields: fields } : undefined
  )
}
