import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipView,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { splitSelectionOf } from '../../../shared/window-ownership/window-split-selection'
import { getActiveSidebarWorkspaceId } from '../../../shared/workspace/identity/workspace-scope'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import {
  resolveWorkspaceShareForKey,
  type SplitWorkspaceShareContext
} from './browser-workspace-ownership-predicate'
import { buildCanDropHelpers } from './runtime-rehydration-write-gate'
import type { CloseIntentProvenanceTracker } from './window-view-close-intent-provenance'
import {
  fenceSecondaryPreservedGlobalFields,
  fenceSharedGlobalAndRuntimeFields
} from './window-view-global-field-fence'
import {
  collectOwnedTabAndLeafIds,
  isOwnedBySender,
  mergeOwnedWorkspaceMaps,
  type WorkspaceOwnerLookup
} from './window-view-record-fence'
import type { WorkspaceShareLookup } from './window-view-split-fence'

export { type WorkspaceOwnerLookup } from './window-view-record-fence'
export { fenceWindowViewRecord } from './window-view-split-fence'

export const WORKSPACE_KEYED_FIELD_SET: ReadonlySet<string> = new Set([
  'activeFileIdByWorktree',
  'activeBrowserTabIdByWorktree',
  'activeTabTypeByWorktree',
  'activeTabIdByWorktree',
  'activeGroupIdByWorktree',
  'lastVisitedAtByWorktreeId'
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
  readonly split?: WindowOwnershipView['split']
}

/** A window sharing a workspace keeps its own split in front; the desktop record holds the owner's. */
export function withSharedSplitSelection(
  update: FencedWindowViewUpdate | null,
  activeGroups: Readonly<Record<string, unknown>> | undefined,
  splitShare: SplitWorkspaceShareContext | undefined,
  ownsWorkspace: (ws: string) => boolean
): FencedWindowViewUpdate | null {
  if (!splitShare || !activeGroups) {
    return update
  }
  for (const [ws, groupId] of Object.entries(activeGroups)) {
    if (typeof groupId !== 'string' || ownsWorkspace(ws)) {
      continue
    }
    const share = resolveWorkspaceShareForKey(splitShare, ws)
    if (share.kind === 'groups' && share.groupIds.has(groupId)) {
      return { ...update, split: splitSelectionOf(groupId) }
    }
  }
  return update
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
  hasSecondaryClaims?: boolean,
  closeIntentProvenance?: CloseIntentProvenanceTracker,
  shareOf?: WorkspaceShareLookup,
  canDropStoredWorkspace?: (workspace: WorkspaceIdentity) => boolean
): {
  readonly state: WorkspaceSessionState
  readonly windowViewUpdate: FencedWindowViewUpdate | null
  readonly rejectedForeignWrite: boolean
} {
  if (hasSecondaryClaims === false && senderWindowKey === MAIN_WINDOW_KEY) {
    closeIntentProvenance?.syncSingleWindowMainSave(stored, incoming, false)
    return { state: incoming, windowViewUpdate: null, rejectedForeignWrite: false }
  }
  const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  const ownsWorkspace = (ws: string): boolean =>
    isOwnedBySender(ownerOf, senderWindowKey, partition, ws)
  const { ownedTabIds } = collectOwnedTabAndLeafIds(
    stored,
    ownerOf,
    senderWindowKey,
    partition,
    incoming.tabsByWorktree,
    shareOf
  )
  const ownsTab = (id: string): boolean => ownedTabIds.has(id)
  const { canDropOwnerOf, canDropWorkspace, canDropTab } = buildCanDropHelpers({
    stored,
    incomingTabsByWorktree: incoming.tabsByWorktree,
    ownerOf,
    senderWindowKey,
    partition,
    canDropStoredWorkspace,
    shareOf
  })
  let rejectedForeignWrite = false
  const markRejected = (): void => {
    rejectedForeignWrite = true
  }
  const splitShare = shareOf ? { senderWindowKey, partition, shareOf } : undefined
  const next: WorkspaceSessionState = { ...incoming }
  mergeOwnedWorkspaceMaps(
    stored,
    incoming,
    next,
    ownsWorkspace,
    ownsTab,
    false,
    markRejected,
    splitShare,
    canDropWorkspace,
    canDropTab
  )
  fenceSharedGlobalAndRuntimeFields({
    stored,
    incoming,
    next,
    partition,
    senderWindowKey,
    ownerOf,
    ownsWorkspace,
    ownsTab,
    canDropWorkspace,
    canDropTab,
    canDropOwnerOf,
    isPatch: false,
    closeIntentProvenance,
    onForeignRejected: markRejected
  })

  let windowViewUpdate: FencedWindowViewUpdate | null = null
  if (senderWindowKey !== MAIN_WINDOW_KEY) {
    windowViewUpdate = withSharedSplitSelection(
      extractWindowSelectionUpdate(incoming, partition),
      incoming.activeGroupIdByWorktree,
      splitShare,
      ownsWorkspace
    )
    for (const key of UNKEYED_SELECTION_KEYS) {
      Object.assign(next, { [key]: stored[key] })
    }
    fenceSecondaryPreservedGlobalFields({ stored, next, isPatch: false })
  }
  return { state: next, windowViewUpdate, rejectedForeignWrite }
}

/** Fence a session:patch to only the sender's owned workspaces and route non-main unkeyed fields. */
export function fenceWindowSessionPatch(
  stored: WorkspaceSessionState,
  incoming: WorkspaceSessionPatch,
  hostId: string | null | undefined,
  senderWindowKey: string,
  ownerOf: WorkspaceOwnerLookup,
  hasSecondaryClaims?: boolean,
  closeIntentProvenance?: CloseIntentProvenanceTracker,
  shareOf?: WorkspaceShareLookup,
  canDropStoredWorkspace?: (workspace: WorkspaceIdentity) => boolean
): {
  readonly patch: WorkspaceSessionPatch
  readonly windowViewUpdate: FencedWindowViewUpdate | null
  readonly rejectedForeignWrite: boolean
} {
  if (hasSecondaryClaims === false && senderWindowKey === MAIN_WINDOW_KEY) {
    closeIntentProvenance?.syncSingleWindowMainSave(stored, incoming, true)
    return { patch: incoming, windowViewUpdate: null, rejectedForeignWrite: false }
  }
  if (Object.keys(incoming).length === 0) {
    return { patch: incoming, windowViewUpdate: null, rejectedForeignWrite: false }
  }
  const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  const ownsWorkspace = (ws: string): boolean =>
    isOwnedBySender(ownerOf, senderWindowKey, partition, ws)
  let ownedTabIdsCache: Set<string> | null = null
  const ownsTab = (id: string): boolean => {
    ownedTabIdsCache ??= collectOwnedTabAndLeafIds(
      stored,
      ownerOf,
      senderWindowKey,
      partition,
      incoming.tabsByWorktree,
      shareOf
    ).ownedTabIds
    return ownedTabIdsCache.has(id)
  }
  const { canDropOwnerOf, canDropWorkspace, canDropTab } = buildCanDropHelpers({
    stored,
    incomingTabsByWorktree: incoming.tabsByWorktree,
    ownerOf,
    senderWindowKey,
    partition,
    canDropStoredWorkspace,
    shareOf
  })
  let rejectedForeignWrite = false
  const markRejected = (): void => {
    rejectedForeignWrite = true
  }
  const splitShare = shareOf ? { senderWindowKey, partition, shareOf } : undefined
  const next: WorkspaceSessionPatch = { ...incoming }
  mergeOwnedWorkspaceMaps(
    stored,
    incoming,
    next,
    ownsWorkspace,
    ownsTab,
    true,
    markRejected,
    splitShare,
    canDropWorkspace,
    canDropTab
  )
  fenceSharedGlobalAndRuntimeFields({
    stored,
    incoming,
    next,
    partition,
    senderWindowKey,
    ownerOf,
    ownsWorkspace,
    ownsTab,
    canDropWorkspace,
    canDropTab,
    canDropOwnerOf,
    isPatch: true,
    closeIntentProvenance,
    onForeignRejected: markRejected
  })

  let windowViewUpdate: FencedWindowViewUpdate | null = null
  if (senderWindowKey !== MAIN_WINDOW_KEY) {
    windowViewUpdate = withSharedSplitSelection(
      extractWindowSelectionUpdate(incoming, partition),
      incoming.activeGroupIdByWorktree,
      splitShare,
      ownsWorkspace
    )
    for (const key of UNKEYED_SELECTION_KEYS) {
      Reflect.deleteProperty(next, key)
    }
    fenceSecondaryPreservedGlobalFields({ stored, next, isPatch: true })
  }
  return { patch: next, windowViewUpdate, rejectedForeignWrite }
}
