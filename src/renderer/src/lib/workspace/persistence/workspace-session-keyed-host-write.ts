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
import { sendHostEntries } from './workspace-session-host-entries-write'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import {
  canKeyedEntriesWithMainOwnedView,
  keyedEntriesWithMainOwnedView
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

export function patchWorkspaceSessionEntriesByHost(
  api: SessionApi,
  fields: readonly SessionRelevantField[],
  build: () => WorkspaceSessionFieldEntries | null,
  state: HostPersistenceState,
  acknowledged: AcknowledgedWorkspaceSessionEntries
): Promise<SessionWriteOutcome | void> | null {
  const { patchEntries } = api
  if (!patchEntries) {
    return null
  }
  const routing = buildHostSessionRouting(state, true)
  const hostIds = acknowledged.settledHosts(routing, fields)
  if (!hostIds) {
    return null
  }
  const entries = build()
  if (!entries) {
    return null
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
        return null
      }
      let hostEntries = entriesByHost.get(hostId)
      if (!hostEntries) {
        hostEntries = {}
        entriesByHost.set(hostId, hostEntries)
      }
      ;(hostEntries[field] ??= {})[worktreeId] = value
    }
  }
  const diffs: [ExecutionHostId, WorkspaceSessionEntriesDiff][] = []
  for (const hostId of hostIds) {
    const hostEntries = entriesByHost.get(hostId)
    if (!hostEntries) {
      continue
    }
    const diff = acknowledged.diffEntries(hostId, hostEntries)
    if (
      !diff ||
      (ORCA_LAYOUT_OWNER_IS_MAIN && !canKeyedEntriesWithMainOwnedView(hostId, diff.patch))
    ) {
      return null
    }
    diffs.push([hostId, diff])
  }
  let skipped = false
  const writes = diffs.map(([hostId, diff]) => {
    const { patch, view } = ORCA_LAYOUT_OWNER_IS_MAIN
      ? (keyedEntriesWithMainOwnedView(hostId, diff.patch) ?? {
          patch: diff.patch,
          view: undefined
        })
      : { patch: diff.patch, view: undefined }
    if (
      view === undefined &&
      Object.keys(patch.fields).length === 0 &&
      Object.keys(patch.entries).length === 0
    ) {
      diff.acknowledge()
      return Promise.resolve()
    }
    return sendHostEntries(
      patchEntries,
      { ...diff, patch },
      hostId,
      acknowledged,
      undefined,
      view,
      () => {
        skipped ||= Object.keys(patch.entries).length > 0 || view !== undefined
      }
    )
  })
  return settleSessionWrites(writes, null).then(() =>
    skipped ? { pendingFields: fields } : undefined
  )
}
