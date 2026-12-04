import { useSyncExternalStore } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowOwnershipSnapshot,
  type WorkspaceWindowClaim
} from '../../../../../shared/window-ownership/window-claims'
import {
  EMPTY_WINDOW_OWNERSHIP_LOOKUP,
  buildWindowOwnershipLookup,
  markerWindowKeyForProject,
  markerWindowKeyForWorkspace,
  ownerWindowKeyOfProjectIdentity,
  type WindowOwnershipLookup
} from '../../../../../shared/window-ownership/window-ownership-lookup'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import {
  claimWindowItem,
  currentWindowKey,
  getWindowOwnershipSnapshot,
  releaseWindowItem,
  subscribeWindowOwnershipSnapshot,
  workspaceIdentityForRenderer,
  workspaceRefForRenderer
} from './window-ownership-client'
import { splitTabMarkerWindowKey } from './tab-window-moves'

const FLOATING_TERMINAL_CLAIM: WorkspaceWindowClaim = {
  kind: 'workspace',
  hostId: LOCAL_EXECUTION_HOST_ID,
  workspaceKey: FLOATING_TERMINAL_WORKTREE_ID
}

const FLOATING_TERMINAL_IDENTITY = workspaceIdentityOf(
  LOCAL_EXECUTION_HOST_ID,
  FLOATING_TERMINAL_WORKTREE_ID
)

let cachedSnapshot: WindowOwnershipSnapshot | null = null
let cachedLookup: WindowOwnershipLookup = EMPTY_WINDOW_OWNERSHIP_LOOKUP

export function getWindowOwnershipIndex(): WindowOwnershipLookup {
  const snapshot = getWindowOwnershipSnapshot()
  if (snapshot !== cachedSnapshot) {
    cachedSnapshot = snapshot
    cachedLookup = buildWindowOwnershipLookup(snapshot)
  }
  return cachedLookup
}

export function useWindowOwnershipIndex(): WindowOwnershipLookup {
  return useSyncExternalStore(
    subscribeWindowOwnershipSnapshot,
    getWindowOwnershipIndex,
    getWindowOwnershipIndex
  )
}

/** O(1): returns the owning window key when another window owns this workspace, else null. */
export function getWorkspaceMarkerWindowKey(
  workspaceKey: string,
  executionHostId?: ExecutionHostId | null,
  lookup: WindowOwnershipLookup = getWindowOwnershipIndex(),
  thisWindowKey: string = currentWindowKey()
): string | null {
  // Wait for a secondary window's own claim to commit before marking rows against it.
  if (thisWindowKey !== MAIN_WINDOW_KEY && !lookup.primaryClaimByWindowKey.has(thisWindowKey)) {
    return null
  }
  if (!lookup.hasNonMainOwners && thisWindowKey === MAIN_WINDOW_KEY) {
    return null
  }
  const identity = workspaceIdentityForRenderer(workspaceKey, executionHostId)
  return markerWindowKeyForWorkspace(lookup, identity, thisWindowKey)
}

/** The window drawing this tab when it is not this window: a tab window holding it, else the workspace's owner. */
export function getWorkspaceTabMarkerWindowKey(
  workspaceKey: string,
  tabId: string,
  executionHostId?: ExecutionHostId | null,
  lookup: WindowOwnershipLookup = getWindowOwnershipIndex(),
  thisWindowKey: string = currentWindowKey()
): string | null {
  const splitMarker = splitTabMarkerWindowKey(
    lookup.snapshot,
    workspaceRefForRenderer(workspaceKey, executionHostId),
    tabId,
    thisWindowKey
  )
  return splitMarker !== undefined
    ? splitMarker
    : getWorkspaceMarkerWindowKey(workspaceKey, executionHostId, lookup, thisWindowKey)
}

/** O(1): returns the owning window key when another window owns this project, else null. */
export function getProjectMarkerWindowKey(
  hostId: ExecutionHostId,
  repoId: string,
  lookup: WindowOwnershipLookup = getWindowOwnershipIndex(),
  thisWindowKey: string = currentWindowKey()
): string | null {
  return markerWindowKeyForProject(lookup, hostId, repoId, thisWindowKey)
}

/** O(1): returns the owning window key for a project (always MAIN_WINDOW_KEY when unclaimed). */
export function getOwnerWindowKeyOfProject(
  hostId: ExecutionHostId,
  repoId: string,
  lookup: WindowOwnershipLookup = getWindowOwnershipIndex()
): string {
  return ownerWindowKeyOfProjectIdentity(lookup, hostId, repoId)
}

/** O(1): whether the current window owns the global floating terminal workspace (W11). */
export function isFloatingTerminalOwnedByThisWindow(
  lookup: WindowOwnershipLookup = getWindowOwnershipIndex(),
  thisWindowKey: string = currentWindowKey()
): boolean {
  return markerWindowKeyForWorkspace(lookup, FLOATING_TERMINAL_IDENTITY, thisWindowKey) === null
}

/**
 * Transfer ownership of the floating terminal workspace to this window through O1's single
 * ownership service (W11): secondary windows claim it as an extra claim without altering their
 * active workspace view; the main window releases it from whichever window currently holds it.
 */
export async function claimFloatingTerminalForThisWindow(): Promise<boolean> {
  const thisWindowKey = currentWindowKey()
  const lookup = getWindowOwnershipIndex()
  const currentOwner =
    lookup.snapshot.ownerByWorkspace[FLOATING_TERMINAL_IDENTITY] ?? MAIN_WINDOW_KEY
  if (currentOwner === thisWindowKey) {
    return true
  }
  if (thisWindowKey === MAIN_WINDOW_KEY) {
    return await releaseWindowItem(currentOwner, FLOATING_TERMINAL_CLAIM)
  }
  const result = await claimWindowItem(
    FLOATING_TERMINAL_CLAIM,
    { windowKey: thisWindowKey },
    { select: false }
  )
  return result.ok
}
