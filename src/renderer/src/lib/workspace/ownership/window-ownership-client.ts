import { useMemo, useSyncExternalStore } from 'react'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type BotWindowClaim,
  type ProjectWindowClaim,
  type WindowClaim,
  type WindowOwnershipSnapshot,
  type WindowWorkspaceRef,
  type WorkspaceSplitWindow,
  type WorkspaceWindowClaim
} from '../../../../../shared/window-ownership/window-claims'
import type { ProjectWindowScope } from '../../../../../shared/sidebar-list/project-window-scope'
import type {
  WindowMoveAction,
  WindowMoveDestinationsResult
} from '../../../../../shared/window-ownership/window-ownership-contracts'
import {
  currentWindowKey,
  isBotWindow,
  isMainWindow,
  isProjectWindow,
  isSecondarySidebarWindow,
  isTabWindow
} from './window-ownership-identity'
import {
  botClaimsForWindowKey,
  claimsForWindowKey,
  isValidOwnershipSnapshot,
  ownerWindowKeyOfAgentSession as resolveAgentSessionOwnerKey,
  ownerWindowKeyOfProject as resolveProjectOwnerKey,
  ownerWindowKeyOfTab as resolveTabOwnerKey,
  ownerWindowKeyOfWorkspace as resolveWorkspaceOwnerKey,
  workspaceClaimsForWindowKey,
  workspaceIdentityForRenderer,
  workspaceRefForRenderer
} from './window-ownership-snapshot-queries'
import { resolveWindowSidebarScope } from './window-sidebar-scope'
import { attachWindowOwnershipClientSync } from './window-ownership-rpc'
import {
  executeWindowMoveDestination,
  resolveWindowMoveAction,
  resolveWindowMoveDestinations,
  type WindowMoveDestinationsOptions
} from './window-move-client'

export * from './window-ownership-identity'
export { workspaceIdentityForRenderer, workspaceRefForRenderer }

export {
  claimWindowItem,
  claimWindowItems,
  focusWindowByKey,
  releaseWindowItem,
  releaseWindowItems,
  releaseWindowItemToTarget,
  releaseWindowItemsToTarget,
  waitForInitialOwnershipSync
} from './window-ownership-rpc'

const EMPTY_SNAPSHOT: WindowOwnershipSnapshot = {
  claims: [],
  ownerByWorkspace: {}
}

const NO_SPLIT_WINDOWS: readonly WorkspaceSplitWindow[] = []

let currentSnapshot: WindowOwnershipSnapshot = EMPTY_SNAPSHOT
let ownershipSnapshotHydrated = false
const snapshotListeners = new Set<() => void>()

function notifySnapshotListeners(): void {
  for (const listener of snapshotListeners) {
    listener()
  }
}

export function subscribeWindowOwnershipSnapshot(listener: () => void): () => void {
  snapshotListeners.add(listener)
  return () => {
    snapshotListeners.delete(listener)
  }
}

export function useWindowOwnershipSnapshot(): WindowOwnershipSnapshot {
  return useSyncExternalStore(
    subscribeWindowOwnershipSnapshot,
    getWindowOwnershipSnapshot,
    getWindowOwnershipSnapshot
  )
}

/** The workspace a tab or secondary sidebar window draws, from its primary tab or first workspace claim. */
export function currentWindowWorkspaceRef(
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): WindowWorkspaceRef | null {
  if (isTabWindow()) {
    const claim = primaryClaimForCurrentWindow(snapshot)
    return claim?.kind === 'group'
      ? { hostId: claim.hostId, workspaceKey: claim.workspaceKey }
      : null
  }
  if (!isSecondarySidebarWindow()) {
    return null
  }
  const claim = workspaceClaimsForWindowKey(currentWindowKey(), snapshot)[0]
  return claim ? { hostId: claim.hostId, workspaceKey: claim.workspaceKey } : null
}

/** Tab windows other than this one holding groups of this workspace; empty when none is popped out. */
export function splitWindowsElsewhere(
  workspaceKey: string,
  executionHostId?: ExecutionHostId | null,
  snapshot: WindowOwnershipSnapshot = currentSnapshot,
  thisWindowKey: string = currentWindowKey()
): readonly WorkspaceSplitWindow[] {
  const entries =
    snapshot.splitByWorkspace?.[workspaceIdentityForRenderer(workspaceKey, executionHostId)]
  if (!entries || entries.length === 0) {
    return NO_SPLIT_WINDOWS
  }
  // A tab window is listed under its own workspace; it is never "elsewhere" to itself.
  const elsewhere = entries.filter((entry) => entry.windowKey !== thisWindowKey)
  return elsewhere.length === entries.length ? entries : elsewhere
}

export function currentWindowProjectClaim(
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): ProjectWindowClaim | null {
  if (!isProjectWindow()) {
    return null
  }
  const claim = primaryClaimForCurrentWindow(snapshot)
  return claim?.kind === 'project' ? claim : null
}

export function useCurrentWindowProjectClaim(): ProjectWindowClaim | null {
  const snapshot = useWindowOwnershipSnapshot()
  return useMemo(() => currentWindowProjectClaim(snapshot), [snapshot])
}

export const currentWindowBotClaims = (
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): readonly BotWindowClaim[] =>
  isSecondarySidebarWindow() ? botClaimsForWindowKey(currentWindowKey(), snapshot) : []

export const useCurrentWindowBotClaims = (): readonly BotWindowClaim[] => {
  const snapshot = useWindowOwnershipSnapshot()
  return useMemo(() => currentWindowBotClaims(snapshot), [snapshot])
}

export const currentWindowWorkspaceClaims = (
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): readonly WorkspaceWindowClaim[] =>
  isSecondarySidebarWindow() ? workspaceClaimsForWindowKey(currentWindowKey(), snapshot) : []

export const useCurrentWindowWorkspaceClaims = (): readonly WorkspaceWindowClaim[] => {
  const snapshot = useWindowOwnershipSnapshot()
  return useMemo(() => currentWindowWorkspaceClaims(snapshot), [snapshot])
}

/** Whether this window renders the bottom status bar: main, project, or any sidebar window holding bots. */
export const windowSupportsStatusBarNow = (
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): boolean =>
  isMainWindow() ||
  isProjectWindow() ||
  (isSecondarySidebarWindow() &&
    (ownershipSnapshotHydrated ? currentWindowBotClaims(snapshot).length > 0 : isBotWindow()))

export const useWindowSupportsStatusBar = (): boolean =>
  windowSupportsStatusBarNow(useWindowOwnershipSnapshot())

export const currentWindowProjectScope = (
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): ProjectWindowScope | undefined =>
  resolveWindowSidebarScope(
    snapshot,
    primaryClaimForCurrentWindow(snapshot),
    currentWindowWorkspaceRef(snapshot),
    claimsForCurrentWindow(snapshot)
  )

export function useCurrentWindowProjectScope(): ProjectWindowScope | undefined {
  const snapshot = useWindowOwnershipSnapshot()
  return useMemo(() => currentWindowProjectScope(snapshot), [snapshot])
}

/** True when main assigned a newly created workspace to a different window than this creator (§5.5, F8). */
export function isCreatedWorkspaceOwnedElsewhere(ownerWindowKey?: string | null): boolean {
  return (
    typeof ownerWindowKey === 'string' &&
    ownerWindowKey.length > 0 &&
    ownerWindowKey !== currentWindowKey()
  )
}

export function getWindowOwnershipSnapshot(): WindowOwnershipSnapshot {
  return currentSnapshot
}

export const claimsForCurrentWindow = (
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): readonly WindowClaim[] => claimsForWindowKey(currentWindowKey(), snapshot)

export const primaryClaimForCurrentWindow = (
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): WindowClaim | null => claimsForCurrentWindow(snapshot)[0] ?? null

export function hasWindowOwnershipSnapshotHydrated(): boolean {
  return ownershipSnapshotHydrated
}

export { executeWindowMoveDestination, type WindowMoveDestinationsOptions }

export const getWindowMoveDestinations = (
  item: WindowClaim,
  options?: WindowMoveDestinationsOptions
): WindowMoveDestinationsResult | null =>
  resolveWindowMoveDestinations(item, currentSnapshot, ownershipSnapshotHydrated, options)

export const planWindowMoveFromSnapshot = (
  item: WindowClaim,
  target: string | null,
  options?: WindowMoveDestinationsOptions & { readonly sourceWindowKey?: string }
): WindowMoveAction =>
  resolveWindowMoveAction(item, target, currentSnapshot, ownershipSnapshotHydrated, options)

export function setWindowOwnershipSnapshot(
  snapshot: WindowOwnershipSnapshot,
  options?: { readonly hydrated?: boolean }
): void {
  const valid = isValidOwnershipSnapshot(snapshot)
  currentSnapshot = valid ? snapshot : EMPTY_SNAPSHOT
  if (options?.hydrated !== undefined) {
    ownershipSnapshotHydrated = options.hydrated
  } else if (
    !valid ||
    (snapshot.claims.length === 0 &&
      Object.keys(snapshot.ownerByWorkspace).length === 0 &&
      Object.keys(snapshot.splitByWorkspace ?? {}).length === 0)
  ) {
    ownershipSnapshotHydrated = false
  }
  notifySnapshotListeners()
}

export const ownerWindowKeyOfProject = (
  hostId: ExecutionHostId,
  repoId: string,
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): string => resolveProjectOwnerKey(hostId, repoId, snapshot)

export const ownerWindowKeyOfWorkspace = (
  workspaceKey: string,
  executionHostId?: ExecutionHostId | null,
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): string => resolveWorkspaceOwnerKey(workspaceKey, executionHostId, snapshot)

export const ownerWindowKeyOfTab = (
  workspaceKey: string,
  tabId: string | null | undefined,
  executionHostId?: ExecutionHostId | null,
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): string => resolveTabOwnerKey(workspaceKey, tabId, executionHostId, snapshot)

export const ownerWindowKeyOfAgentSession = (
  workspaceKey: string,
  sessionId: string,
  executionHostId?: ExecutionHostId | null,
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): string => resolveAgentSessionOwnerKey(workspaceKey, sessionId, executionHostId, snapshot)

export const isTabOwnedByThisWindow = (
  workspaceKey: string,
  tabId: string | null | undefined,
  executionHostId?: ExecutionHostId | null,
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): boolean =>
  ownerWindowKeyOfTab(workspaceKey, tabId, executionHostId, snapshot) === currentWindowKey()

/** True when this is a tab window and `workspaceKey` is the workspace its group claims belong to. */
export function isCurrentTabWindowWorkspace(
  workspaceKey: string,
  executionHostId?: ExecutionHostId | null,
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): boolean {
  if (!isTabWindow()) {
    return false
  }
  const claim = currentWindowWorkspaceRef(snapshot)
  if (!claim) {
    return false
  }
  return (
    workspaceIdentityOf(claim.hostId, claim.workspaceKey) ===
    workspaceIdentityForRenderer(workspaceKey, executionHostId)
  )
}

export function isWorkspaceOwnedByThisWindow(
  workspaceKey: string,
  executionHostId?: ExecutionHostId | null,
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): boolean {
  const thisKey = currentWindowKey()
  const owners = snapshot.ownerByWorkspace
  // Fast path with one window: empty non-main map means main owns everything.
  if (thisKey === MAIN_WINDOW_KEY && Object.keys(owners).length === 0) {
    return true
  }
  return ownerWindowKeyOfWorkspace(workspaceKey, executionHostId, snapshot) === thisKey
}

/** Route selection to the workspace's owning window when this window does not own it; returns true if routed elsewhere. */
export function routeWorkspaceSelectionToOwner(
  workspaceKey: string,
  executionHostId?: ExecutionHostId | null
): boolean {
  if (isWorkspaceOwnedByThisWindow(workspaceKey, executionHostId)) {
    return false
  }
  selectInOwnerWindow(workspaceRefForRenderer(workspaceKey, executionHostId))
  return true
}

/** Raise the window that owns `ref`, on `tabId` when given; false when this client has no ownership api. */
export function selectInOwnerWindow(ref: WindowWorkspaceRef, tabId?: string | null): boolean {
  const select = typeof window !== 'undefined' ? window.api?.ownership?.select : undefined
  if (!select) {
    return false
  }
  void select(ref, { focus: true, ...(tabId ? { tabId } : {}) }).catch((error: unknown) => {
    console.warn('[ownership] Failed to select the owner window:', error)
  })
  return true
}

/** Subscribe to main's ownership snapshot pushes and hydrate on boot. */
export function startWindowOwnershipClientSync(unsubs: (() => void)[]): void {
  attachWindowOwnershipClientSync(unsubs, (snapshot) =>
    setWindowOwnershipSnapshot(snapshot, { hydrated: true })
  )
}
