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
import {
  buildHostSessionRouting,
  type HostPersistenceState,
  type HostSessionRouting,
  type SessionApi
} from './workspace-session-host-persistence'
import { isEmptyEntriesPatch, sendHostEntries } from './workspace-session-host-entries-write'
import { settleSessionWrites, type SessionWriteOutcome } from './desktop-relay-write-plan'
import type {
  AcknowledgedWorkspaceSessionEntries,
  WorkspaceSessionEntriesDiff,
  WorkspaceSessionFieldEntries
} from './workspace-session-acknowledged-entries'
import type { WorkspaceSessionKeyedWrite } from './workspace-session-keyed-write'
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
import { holdsWslMovedFolderChat } from '@/store/repos/wsl-moved-folder-chats'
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

type HostChanges = { entries: WorkspaceSessionFieldEntries; removals?: Record<string, string[]> }

function ensureHostChanges(
  byHost: Map<ExecutionHostId, HostChanges>,
  hostId: ExecutionHostId
): HostChanges {
  let changes = byHost.get(hostId)
  if (!changes) {
    changes = { entries: {} }
    byHost.set(hostId, changes)
  }
  return changes
}

/** Sorts changes by the host that saves them. `skip` drops a change this window doesn't save; null refuses the whole keyed save. */
function groupChangesByHost(
  built: WorkspaceSessionKeyedWrite,
  hostOf: (field: string, key: string, isRemoval: boolean) => ExecutionHostId | 'skip' | null
): Map<ExecutionHostId, HostChanges> | null {
  const byHost = new Map<ExecutionHostId, HostChanges>()
  for (const [field, values] of Object.entries(built.entries ?? {})) {
    for (const [key, value] of Object.entries(values ?? {})) {
      const hostId = hostOf(field, key, false)
      if (!hostId) {
        return null
      }
      if (hostId !== 'skip') {
        const { entries } = ensureHostChanges(byHost, hostId)
        ;(entries[field] ??= {})[key] = value
      }
    }
  }
  for (const [field, keys] of Object.entries(built.removals ?? {})) {
    for (const key of keys) {
      const hostId = hostOf(field, key, true)
      if (!hostId) {
        return null
      }
      if (hostId !== 'skip') {
        const removals = (ensureHostChanges(byHost, hostId).removals ??= {})
        ;(removals[field] ??= []).push(key)
      }
    }
  }
  return byHost
}

type HostDiff = [ExecutionHostId, WorkspaceSessionEntriesDiff]

function diffHostChanges(
  byHost: ReadonlyMap<ExecutionHostId, HostChanges>,
  globalFields: WorkspaceSessionKeyedWrite['fields'],
  state: HostPersistenceState,
  acknowledged: AcknowledgedWorkspaceSessionEntries
): HostDiff[] | null {
  const diffs: HostDiff[] = []
  for (const [hostId, { entries, removals }] of byHost) {
    if (mainOwnsLayoutOf(hostId) && !hasWindowLayoutCopy(hostId)) {
      return null
    }
    const isLocal = hostId === LOCAL_EXECUTION_HOST_ID
    const globals = isLocal ? globalFields : undefined
    const diff = acknowledged.diffEntries(hostId, entries, removals, globals)
    if (!diff) {
      return null
    }
    if (isLocal) {
      completeSecondarySelectionFields(diff.patch, state)
    }
    diffs.push([hostId, diff])
  }
  return diffs
}

type HostWrite = {
  hostId: ExecutionHostId
  diff: WorkspaceSessionEntriesDiff
  view?: WindowViewRecord
}

/** The writes to send, or null when a layout copy is missing. Acknowledges hosts with nothing to send and updates the layout copies, so send right after. */
function prepareHostWrites(diffs: readonly HostDiff[]): HostWrite[] | null {
  const writes: HostWrite[] = []
  for (const [hostId, diff] of diffs) {
    if (isEmptyEntriesPatch(diff.patch)) {
      diff.acknowledge()
      continue
    }
    const mapped = keyedEntriesWithMainOwnedView(hostId, diff.patch, {
      hasResentKeys: diff.hasResentKeys
    })
    if (!mapped) {
      return null
    }
    if (isEmptyEntriesPatch(mapped.patch) && !mapped.view) {
      diff.acknowledge()
      continue
    }
    writes.push({ hostId, diff: { ...diff, patch: mapped.patch }, view: mapped.view })
  }
  return writes
}

/** Sends each host only its changed entries, and global fields to `local`; null when the caller must save whole fields. */
export function patchWorkspaceSessionEntriesByHost(
  api: SessionApi,
  fields: readonly SessionRelevantField[],
  build: () => WorkspaceSessionKeyedWrite | null,
  state: HostPersistenceState,
  acknowledged: AcknowledgedWorkspaceSessionEntries
): Promise<SessionWriteOutcome | void> | null {
  const { patchEntries } = api
  if (!patchEntries) {
    return null
  }
  const routing = buildHostSessionRouting(state)
  const hostIdByWorktreeId = routingTeammateViews(routing.hostIdByWorktreeId)
  const settledHostIds = acknowledged.settledHosts(routing, fields)
  const built = build()
  if (!built) {
    return null
  }
  const hasGlobals = Boolean(built.fields && Object.keys(built.fields).length > 0)
  if (!settledHostIds && hasGlobals) {
    return null
  }
  const byHost = groupChangesByHost(built, (field, key, isRemoval) => {
    const owner = resolveKeyedEntryOwner(field, key, state, hostIdByWorktreeId)
    if (!owner) {
      return null
    }
    const { hostId, worktreeId } = owner
    if (isSkippedMainOwnedPartition(hostId)) {
      return 'skip'
    }
    const needsWholeSave =
      !settledHostIds?.has(hostId) ||
      isTeammateViewHostId(hostId) ||
      isContestedWorkspace(state, routing, field, worktreeId, key) ||
      // Only the whole split leaves a moved folder's kept chats out of the host's partition.
      (!isRemoval && holdsWslMovedFolderChat(state, worktreeId))
    return needsWholeSave ? null : hostId
  })
  if (!byHost) {
    return null
  }
  if (!settledHostIds) {
    // Grouping refused anything not skipped, so nothing is left to save.
    return Promise.resolve(undefined)
  }
  if (hasGlobals) {
    // `local` carries global focus/history/close-intent fields once (matching `withoutNonLocalMainOwnedGlobals`).
    ensureHostChanges(byHost, LOCAL_EXECUTION_HOST_ID)
  }
  const diffs = diffHostChanges(byHost, built.fields, state, acknowledged)
  if (!diffs) {
    return null
  }

  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
    verifyKeyedSessionWriteOracle(state, fields, acknowledged, routing, diffs)
  }

  const writes = prepareHostWrites(diffs)
  if (!writes) {
    return null
  }
  if (writes.length === 0) {
    return Promise.resolve(undefined)
  }
  let skipped = false
  const sent = writes.map(({ hostId, diff, view }) =>
    sendHostEntries(patchEntries, diff, hostId, acknowledged, view, () => {
      skipped = true
    })
  )
  return settleSessionWrites(sent).then(() => (skipped ? { pendingFields: fields } : undefined))
}
