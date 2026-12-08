import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { normalizeWorkspaceSessionKeyToWorkspaceId as normalizeWorkspaceSessionKeyToWorktreeId } from '../../../../../shared/workspace/identity/workspace-scope'
import { isTeammateViewHostId } from '../../../../../shared/workspace/identity/teammate-view-owner-name'
import { contestedPartitionHosts } from '../../../../../shared/workspace-session/workspace-session-contested-primary-host'
import { isWorkspaceSessionRecord } from '../../../../../shared/workspace-session/workspace-session-host-records'
import type {
  AcknowledgedWorkspaceSessionEntries,
  WorkspaceSessionEntriesDiff,
  WorkspaceSessionFieldEntries
} from './workspace-session-acknowledged-entries'
import {
  isEmptyEntriesPatch,
  sendHostEntries,
  type CarriedRelayStatus
} from './workspace-session-host-entries-write'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { recordLayoutFallback } from '../../../../../shared/workspace-layout/layout-fallback-counters'
import type { WindowViewRecord } from '../../../../../shared/workspace-layout/persistence/window-view-record'
import {
  hasWindowLayoutCopy,
  keyedEntriesWithMainOwnedView,
  mainOwnsLayoutOf
} from './main-owned-session-saves'
import {
  buildHostSessionRouting,
  type HostPersistenceState,
  type HostSessionRouting,
  type SessionApi
} from './workspace-session-host-persistence'
import type { SessionRelevantField } from './workspace-session'
import { settleSessionWrites, type SessionWriteOutcome } from './desktop-relay-write-plan'
import { routingTeammateViews } from './workspace-session-view-routing'

function isContestedWorkspace(
  state: HostPersistenceState,
  routing: HostSessionRouting,
  field: string,
  worktreeId: string
): boolean {
  const rawWorktreeId = normalizeWorkspaceSessionKeyToWorktreeId(worktreeId)
  if (contestedPartitionHosts(routing.claims.get(rawWorktreeId) ?? []).length > 1) {
    return true
  }
  return Object.values(state.contestedHostWorkspaceSessions ?? {}).some((slice) => {
    const parkedFields: Record<string, unknown> = slice ?? {}
    const parked = parkedFields[field]
    return isWorkspaceSessionRecord(parked) && Object.hasOwn(parked, worktreeId)
  })
}

const declineKeyedWrite = (): null => {
  recordLayoutFallback('renderer_save.keyed_write_declined')
  return null
}

export function patchWorkspaceSessionEntriesByHost(
  api: SessionApi,
  fields: readonly SessionRelevantField[],
  build: () => WorkspaceSessionFieldEntries | null,
  state: HostPersistenceState,
  acknowledged: AcknowledgedWorkspaceSessionEntries
): Promise<SessionWriteOutcome | void> | null {
  const { patchEntries } = api
  if (!patchEntries) {
    return declineKeyedWrite()
  }
  const routing = buildHostSessionRouting(state, true)
  const hostIds = acknowledged.settledHosts(routing, fields)
  if (!hostIds) {
    return declineKeyedWrite()
  }
  const entries = build()
  if (!entries) {
    return declineKeyedWrite()
  }
  const hostIdByWorktreeId = routingTeammateViews(routing.hostIdByWorktreeId)
  const entriesByHost = new Map<ExecutionHostId, WorkspaceSessionFieldEntries>()
  for (const [field, values] of Object.entries(entries)) {
    for (const [worktreeId, value] of Object.entries(values)) {
      const hostId = hostIdByWorktreeId(worktreeId)
      if (
        isTeammateViewHostId(hostId) ||
        !hostIds.has(hostId) ||
        isContestedWorkspace(state, routing, field, worktreeId)
      ) {
        return declineKeyedWrite()
      }
      let hostEntries = entriesByHost.get(hostId)
      if (!hostEntries) {
        hostEntries = {}
        entriesByHost.set(hostId, hostEntries)
      }
      ;(hostEntries[field] ??= {})[worktreeId] = value
    }
  }
  // Switch-on skips untouched partitions entirely; switch-off preserves empty saves for unchanged-save handling.
  const targetHosts = ORCA_LAYOUT_OWNER_IS_MAIN ? [...entriesByHost.keys()] : [...hostIds]
  const diffs: [ExecutionHostId, WorkspaceSessionEntriesDiff][] = []
  for (const hostId of targetHosts) {
    if (ORCA_LAYOUT_OWNER_IS_MAIN && mainOwnsLayoutOf(hostId) && !hasWindowLayoutCopy(hostId)) {
      return declineKeyedWrite()
    }
    const diff = acknowledged.diffEntries(hostId, entriesByHost.get(hostId) ?? {})
    if (!diff) {
      return declineKeyedWrite()
    }
    diffs.push([hostId, diff])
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
        hadChanges: Object.keys(diff.patch.entries).length > 0 || Boolean(mapped.view)
      })
      continue
    }
    prepared.push({
      hostId,
      diff,
      hadChanges: Object.keys(diff.patch.entries).length > 0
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
