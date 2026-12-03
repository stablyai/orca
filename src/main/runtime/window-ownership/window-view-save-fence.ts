import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipView
} from '../../../shared/window-ownership/window-claims'
import { getActiveSidebarWorkspaceId } from '../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceSessionEntriesPatch } from '../../../shared/workspace-session/workspace-session-entries-patch'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import {
  fenceSecondaryGlobalAndRuntimeFields,
  RUNTIME_LAYOUT_WORKSPACE_FIELD_SET,
  SECONDARY_PRESERVED_GLOBAL_FIELD_SET
} from './window-view-global-field-fence'
import {
  collectOwnedTabAndLeafIds,
  fenceWindowViewRecord,
  filterRecordByKeys,
  isOwnedBySender,
  mergeOwnedWorkspaceMaps,
  type WorkspaceOwnerLookup
} from './window-view-record-fence'

export { fenceWindowViewRecord, type WorkspaceOwnerLookup } from './window-view-record-fence'

const WORKSPACE_KEYED_FIELD_SET: ReadonlySet<string> = new Set([
  'activeFileIdByWorktree',
  'activeBrowserTabIdByWorktree',
  'activeTabTypeByWorktree',
  'activeTabIdByWorktree',
  'activeGroupIdByWorktree',
  'lastVisitedAtByWorktreeId',
  'browserPagesByWorkspace'
])

const UNKEYED_SELECTION_KEYS: readonly (keyof WorkspaceSessionPatch)[] = [
  'activeRepoId',
  'activeWorkspaceKey',
  'activeWorkspaceExecutionHostId',
  'activeWorktreeId',
  'activeTabId'
]

export type FencedWindowViewUpdate = {
  readonly activeWorkspace?: WindowOwnershipView['activeWorkspace']
  readonly activeRepoId?: WindowOwnershipView['activeRepoId']
}

export function extractWindowSelectionUpdate(
  source: Pick<
    WorkspaceSessionPatch,
    'activeRepoId' | 'activeWorkspaceKey' | 'activeWorkspaceExecutionHostId' | 'activeWorktreeId'
  >,
  partition: ExecutionHostId
): FencedWindowViewUpdate | null {
  const hasWorkspaceField =
    Object.hasOwn(source, 'activeWorkspaceKey') ||
    Object.hasOwn(source, 'activeWorktreeId') ||
    Object.hasOwn(source, 'activeWorkspaceExecutionHostId')
  const hasRepoField = Object.hasOwn(source, 'activeRepoId')
  if (!hasWorkspaceField && !hasRepoField) {
    return null
  }
  const update: {
    activeWorkspace?: WindowOwnershipView['activeWorkspace']
    activeRepoId?: WindowOwnershipView['activeRepoId']
  } = {}
  if (hasWorkspaceField) {
    const workspaceKey = getActiveSidebarWorkspaceId(
      source.activeWorkspaceKey ?? null,
      source.activeWorktreeId ?? null
    )
    if (workspaceKey) {
      const hostId = normalizeExecutionHostId(source.activeWorkspaceExecutionHostId) ?? partition
      update.activeWorkspace = { hostId, workspaceKey }
    } else {
      update.activeWorkspace = null
    }
  }
  if (hasRepoField) {
    update.activeRepoId = source.activeRepoId ?? null
  }
  return update
}

/** Fence a full session:set or shutdown save to only the sender's owned workspaces. */
export function fenceWindowSessionStateSave(
  stored: WorkspaceSessionState,
  incoming: WorkspaceSessionState,
  hostId: string | null | undefined,
  senderWindowKey: string,
  ownerOf: WorkspaceOwnerLookup,
  hasSecondaryClaims?: boolean
): {
  readonly state: WorkspaceSessionState
  readonly windowViewUpdate: FencedWindowViewUpdate | null
} {
  if (hasSecondaryClaims === false && senderWindowKey === MAIN_WINDOW_KEY) {
    return { state: incoming, windowViewUpdate: null }
  }
  const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  const ownsWorkspace = (ws: string): boolean =>
    isOwnedBySender(ownerOf, senderWindowKey, partition, ws)
  const { ownedTabIds } = collectOwnedTabAndLeafIds(stored, ownerOf, senderWindowKey, partition)
  const ownsTab = (id: string): boolean => ownedTabIds.has(id)
  const next: WorkspaceSessionState = { ...incoming }
  mergeOwnedWorkspaceMaps(stored, incoming, next, ownsWorkspace, ownsTab, false)

  let windowViewUpdate: FencedWindowViewUpdate | null = null
  if (senderWindowKey !== MAIN_WINDOW_KEY) {
    windowViewUpdate = extractWindowSelectionUpdate(incoming, partition)
    for (const key of UNKEYED_SELECTION_KEYS) {
      Object.assign(next, { [key]: stored[key] })
    }
    fenceSecondaryGlobalAndRuntimeFields({
      stored,
      incoming,
      next,
      partition,
      ownsWorkspace,
      ownsTab,
      isPatch: false
    })
  }
  return { state: next, windowViewUpdate }
}

/** Fence a session:patch to only the sender's owned workspaces and route non-main unkeyed fields. */
export function fenceWindowSessionPatch(
  stored: WorkspaceSessionState,
  incoming: WorkspaceSessionPatch,
  hostId: string | null | undefined,
  senderWindowKey: string,
  ownerOf: WorkspaceOwnerLookup,
  hasSecondaryClaims?: boolean
): {
  readonly patch: WorkspaceSessionPatch
  readonly windowViewUpdate: FencedWindowViewUpdate | null
} {
  if (hasSecondaryClaims === false && senderWindowKey === MAIN_WINDOW_KEY) {
    return { patch: incoming, windowViewUpdate: null }
  }
  const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  const ownsWorkspace = (ws: string): boolean =>
    isOwnedBySender(ownerOf, senderWindowKey, partition, ws)
  const { ownedTabIds } = collectOwnedTabAndLeafIds(stored, ownerOf, senderWindowKey, partition)
  const ownsTab = (id: string): boolean => ownedTabIds.has(id)
  const next: WorkspaceSessionPatch = { ...incoming }
  mergeOwnedWorkspaceMaps(stored, incoming, next, ownsWorkspace, ownsTab, true)

  let windowViewUpdate: FencedWindowViewUpdate | null = null
  if (senderWindowKey !== MAIN_WINDOW_KEY) {
    windowViewUpdate = extractWindowSelectionUpdate(incoming, partition)
    for (const key of UNKEYED_SELECTION_KEYS) {
      Reflect.deleteProperty(next, key)
    }
    fenceSecondaryGlobalAndRuntimeFields({
      stored,
      incoming,
      next,
      partition,
      ownsWorkspace,
      ownsTab,
      isPatch: true
    })
  }
  return { patch: next, windowViewUpdate }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Fence a session:patch-entries payload before applying it to the stored partition. */
export function fenceWindowSessionEntriesPatch(
  stored: WorkspaceSessionState,
  incoming: WorkspaceSessionEntriesPatch,
  hostId: string | null | undefined,
  senderWindowKey: string,
  ownerOf: WorkspaceOwnerLookup,
  hasSecondaryClaims?: boolean
): {
  readonly entriesPatch: WorkspaceSessionEntriesPatch
  readonly windowViewUpdate: FencedWindowViewUpdate | null
} {
  if (hasSecondaryClaims === false && senderWindowKey === MAIN_WINDOW_KEY) {
    return { entriesPatch: incoming, windowViewUpdate: null }
  }
  const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  const isRuntimePartition = parseExecutionHostId(partition)?.kind === 'runtime'
  const ownsWorkspace = (ws: string): boolean =>
    isOwnedBySender(ownerOf, senderWindowKey, partition, ws)
  const { ownedTabIds } = collectOwnedTabAndLeafIds(stored, ownerOf, senderWindowKey, partition)
  const ownsTab = (tabId: string): boolean => ownedTabIds.has(tabId)

  const { patch: fencedFields, windowViewUpdate } = fenceWindowSessionPatch(
    stored,
    incoming.fields,
    hostId,
    senderWindowKey,
    ownerOf,
    hasSecondaryClaims
  )
  const fencedEntries: WorkspaceSessionEntriesPatch['entries'] = {}
  for (const [field, diff] of Object.entries(incoming.entries)) {
    if (!diff) {
      continue
    }
    if (senderWindowKey !== MAIN_WINDOW_KEY && SECONDARY_PRESERVED_GLOBAL_FIELD_SET.has(field)) {
      continue
    }
    const keepKey =
      WORKSPACE_KEYED_FIELD_SET.has(field) ||
      (isRuntimePartition && RUNTIME_LAYOUT_WORKSPACE_FIELD_SET.has(field))
        ? ownsWorkspace
        : field === 'localOnlyScrollbackByTabId' ||
            (isRuntimePartition && field === 'terminalLayoutsByTabId')
          ? ownsTab
          : null
    if (!keepKey) {
      Object.assign(fencedEntries, { [field]: diff })
      continue
    }
    const rawSet: unknown = diff.set
    const filteredSet = isPlainRecord(rawSet) ? filterRecordByKeys(rawSet, keepKey) : undefined
    const filteredRemove = diff.remove?.filter(keepKey)
    const hasSet = filteredSet !== undefined && Object.keys(filteredSet).length > 0
    const hasRemove = filteredRemove !== undefined && filteredRemove.length > 0
    if (hasSet || hasRemove) {
      Object.assign(fencedEntries, {
        [field]: {
          ...(hasSet ? { set: filteredSet } : {}),
          ...(hasRemove ? { remove: filteredRemove } : {})
        }
      })
    }
  }
  return {
    entriesPatch: { fields: fencedFields, entries: fencedEntries },
    windowViewUpdate
  }
}

export type WindowSessionOwnershipAdapter = {
  readonly ownerOf: WorkspaceOwnerLookup
  readonly hasSecondaryClaims: () => boolean
  readonly updateWindowView: (windowKey: string, update: Partial<WindowOwnershipView>) => void
}

/** Bound view-save fence helpers that also forward non-main selection updates to windowOwnership. */
export function createWindowSessionFencer(ownership: WindowSessionOwnershipAdapter) {
  const apply = (key: string, update: FencedWindowViewUpdate | null): void => {
    if (update && key !== MAIN_WINDOW_KEY) {
      ownership.updateWindowView(key, update)
    }
  }
  const ownerOf: WorkspaceOwnerLookup = (ws) => ownership.ownerOf(ws)
  const hasSecondary = (): boolean => ownership.hasSecondaryClaims()
  return {
    fenceState: (
      stored: WorkspaceSessionState,
      incoming: WorkspaceSessionState,
      hostId: string | null | undefined,
      key: string
    ): WorkspaceSessionState => {
      const r = fenceWindowSessionStateSave(stored, incoming, hostId, key, ownerOf, hasSecondary())
      apply(key, r.windowViewUpdate)
      return r.state
    },
    fencePatch: (
      stored: WorkspaceSessionState,
      incoming: WorkspaceSessionPatch,
      hostId: string | null | undefined,
      key: string
    ): WorkspaceSessionPatch => {
      const r = fenceWindowSessionPatch(stored, incoming, hostId, key, ownerOf, hasSecondary())
      apply(key, r.windowViewUpdate)
      return r.patch
    },
    fenceEntriesPatch: (
      stored: WorkspaceSessionState,
      incoming: WorkspaceSessionEntriesPatch,
      hostId: string | null | undefined,
      key: string
    ): WorkspaceSessionEntriesPatch => {
      const r = fenceWindowSessionEntriesPatch(
        stored,
        incoming,
        hostId,
        key,
        ownerOf,
        hasSecondary()
      )
      apply(key, r.windowViewUpdate)
      return r.entriesPatch
    },
    fenceView: (
      stored: WorkspaceSessionState,
      record: Parameters<typeof fenceWindowViewRecord>[1],
      hostId: string | null | undefined,
      key: string
    ) => fenceWindowViewRecord(stored, record, hostId, key, ownerOf, hasSecondary())
  }
}
