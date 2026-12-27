import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import {
  composeWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  parseWorktreeHostIdentity,
  type HostScopedWorktreeKey
} from '../../../../../shared/worktree/host-qualified-identity'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import { findKnownWorktreeById } from '../worktrees/listing/detected-worktree-meta'
import { tryRuntimeTargetForWorktreeOwner } from '../worktrees/listing/worktree-owner-target'
import { omitRecordKeys } from '../worktrees/teardown/record-key-omission'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { AppState, AppStoreGet, AppStoreSet } from '../../types'
import { workspaceLiveMarkerKeysForHost } from './workspace-marker-host'
import { folderRowToMark, isWorkspaceFlagSet } from './workspace-unread-flag-reads'

// Which workspace flags this window's markers raised, and which of those markers still hold them.

/**
 * Record that a marker raises this workspace's flag, unless the flag is already up for another
 * reason (Mark as unread, a peer, a previous session): settling must not lower what it did not raise.
 * Checked before the raise, while the row still says whether the flag was down.
 */
export function noteMarkerRaise(set: AppStoreSet, get: AppStoreGet, worktreeId: string): void {
  const state = get()
  const workspaceScope = parseWorkspaceKey(worktreeId)
  const folderRow =
    workspaceScope?.type === 'folder'
      ? folderRowToMark(state, worktreeId, workspaceScope.folderWorkspaceId)
      : undefined
  const row = folderRow ?? findKnownWorktreeById(state, worktreeId)
  const hostId = folderRow
    ? getFolderWorkspaceHostId(folderRow, state.projectGroups)
    : getResolvedExecutionHostIdForWorktree(state, worktreeId)
  if (!row || row.isUnread || !hostId) {
    return
  }
  const identity = composeWorktreeHostIdentity(hostId, worktreeId)
  const raise = state.workspaceUnreadRaisedByMarkers[identity]
  if (raise === 'pending') {
    return
  }
  const hostRow = folderRow ?? findKnownWorktreeById(state, worktreeId, hostId)
  // Our own reads drop the raise and our own opening marks it `opened`, so a saved one seen down
  // with markers left was read elsewhere, unless the row predates the save.
  const readElsewhere =
    typeof raise === 'object' &&
    hostRow &&
    !hostRow.isUnread &&
    hostRow.lastActivityAt >= raise.savedActivityAt
      ? [...workspaceLiveMarkerKeysForHost(state, worktreeId, hostId)]
      : []
  set((s) => ({
    workspaceUnreadRaisedByMarkers: { ...s.workspaceUnreadRaisedByMarkers, [identity]: 'pending' },
    ...(readElsewhere.length > 0
      ? { unreadMarkersReadElsewhere: withMarkersReadIn(s, readElsewhere, identity) }
      : {})
  }))
}

/** Markers go away in many places, so the one write that adds entries also drops those of gone markers. */
function withMarkersReadIn(
  s: AppState,
  markerKeys: readonly string[],
  identity: HostScopedWorktreeKey
): AppState['unreadMarkersReadElsewhere'] {
  const gone = Object.keys(s.unreadMarkersReadElsewhere).filter(
    (key) => !s.unreadTerminalTabs[key] && !s.unreadAgentCompletionPanes[key]
  )
  const next = { ...omitRecordKeys(s.unreadMarkersReadElsewhere, gone) }
  for (const key of markerKeys) {
    next[key] = new Set([...(next[key] ?? []), identity])
  }
  return next
}

/** This window opened the workspace on a paired host: its raises there no longer prove a read elsewhere. */
export function noteMarkerRaisesOpened(
  set: AppStoreSet,
  get: AppStoreGet,
  worktreeId: string,
  environmentId: string
): void {
  const state = get()
  const opened = markerRaiseIdentities(state, worktreeId).filter((identity) => {
    const hostId = getExecutionHostIdFromWorktreeHostIdentity(identity)
    const owner = tryRuntimeTargetForWorktreeOwner(state, worktreeId, hostId)
    return owner?.kind === 'environment' && owner.environmentId === environmentId
  })
  if (opened.length === 0) {
    return
  }
  set((s) => ({
    workspaceUnreadRaisedByMarkers: {
      ...s.workspaceUnreadRaisedByMarkers,
      ...Object.fromEntries(opened.map((identity) => [identity, 'opened' as const]))
    }
  }))
}

/** Once the host keeps the raise, a lowered flag is evidence of a read; a refused raise never is, nor is a shared bot's, kept only in this window. */
export async function noteMarkerRaiseSaved(
  set: AppStoreSet,
  get: AppStoreGet,
  worktreeId: string,
  hostId: ExecutionHostId | null,
  save: Promise<boolean>,
  savedActivityAt: number
): Promise<void> {
  if (
    !(await save) ||
    !hostId ||
    isSharedBotHost(hostId) ||
    !isWorkspaceFlagSet(get(), worktreeId, hostId)
  ) {
    return
  }
  const identity = composeWorktreeHostIdentity(hostId, worktreeId)
  set((s) => {
    const raise = s.workspaceUnreadRaisedByMarkers[identity]
    // Not only `pending`: an earlier raise's late save may have settled this one with an older stamp.
    return raise && raise !== 'opened'
      ? {
          workspaceUnreadRaisedByMarkers: {
            ...s.workspaceUnreadRaisedByMarkers,
            [identity]: { savedActivityAt }
          }
        }
      : s
  })
}

/** New news under a marker key: its marker holds the flag again wherever another read covered it. */
export function holdFlagAgain(set: AppStoreSet, markerKey: string): void {
  set((s) =>
    s.unreadMarkersReadElsewhere[markerKey]
      ? {
          unreadMarkersReadElsewhere: omitRecordKeys(s.unreadMarkersReadElsewhere, [markerKey])
        }
      : s
  )
}

export function markerRaiseIdentities(
  state: AppState,
  worktreeId: string,
  executionHostId?: ExecutionHostId | null
) {
  return Object.keys(state.workspaceUnreadRaisedByMarkers).flatMap((key) => {
    const identity = parseWorktreeHostIdentity(key)
    return identity &&
      getWorktreeIdFromHostIdentity(identity) === worktreeId &&
      (!executionHostId || getExecutionHostIdFromWorktreeHostIdentity(identity) === executionHostId)
      ? [identity]
      : []
  })
}

/** Drop provenance for cleared host rows, or the row whose flag the user takes over. */
export function forgetMarkerRaise(
  set: AppStoreSet,
  get: AppStoreGet,
  worktreeId: string,
  options?: { evenIfFlagged?: boolean; executionHostId?: ExecutionHostId | null }
): void {
  const state = get()
  const cleared = markerRaiseIdentities(state, worktreeId, options?.executionHostId).filter(
    (identity) =>
      options?.evenIfFlagged ||
      !isWorkspaceFlagSet(state, worktreeId, getExecutionHostIdFromWorktreeHostIdentity(identity))
  )
  if (cleared.length === 0) {
    return
  }
  set((s) => {
    const next = { ...s.workspaceUnreadRaisedByMarkers }
    for (const identity of cleared) {
      delete next[identity]
    }
    return { workspaceUnreadRaisedByMarkers: next }
  })
}
