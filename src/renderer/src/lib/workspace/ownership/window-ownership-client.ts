import { useMemo, useSyncExternalStore } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type ProjectWindowClaim,
  type WindowClaim,
  type WindowOwnershipSnapshot,
  type WindowWorkspaceRef,
  type WorkspaceIdentity
} from '../../../../../shared/window-ownership/window-claims'
import type { PreloadWindowKind } from '../../../../../shared/window-ownership/window-identity-arguments'
import type { ProjectWindowScope } from '../../../../../shared/sidebar-list/project-window-scope'
import type {
  ClaimResult,
  ClaimTarget,
  WindowMoveDestinationsResult
} from '../../../../../shared/window-ownership/window-ownership-contracts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity,
  parseWorktreeHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

const EMPTY_SNAPSHOT: WindowOwnershipSnapshot = {
  claims: [],
  ownerByWorkspace: {}
}

let currentSnapshot: WindowOwnershipSnapshot = EMPTY_SNAPSHOT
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

function isValidOwnershipSnapshot(value: unknown): value is WindowOwnershipSnapshot {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  if (!('claims' in value) || !('ownerByWorkspace' in value)) {
    return false
  }
  return (
    Array.isArray(value.claims) &&
    typeof value.ownerByWorkspace === 'object' &&
    value.ownerByWorkspace !== null
  )
}

export function currentWindowKey(): string {
  const raw = typeof window !== 'undefined' ? window.api?.ownership?.windowKey : undefined
  return typeof raw === 'string' && raw.length > 0 ? raw : MAIN_WINDOW_KEY
}

export function currentWindowKind(): PreloadWindowKind {
  const raw = typeof window !== 'undefined' ? window.api?.ownership?.windowKind : undefined
  return raw === 'workspace' ||
    raw === 'project' ||
    raw === 'tab' ||
    raw === 'dashboard' ||
    raw === 'space'
    ? raw
    : 'main'
}

export function isMainWindow(): boolean {
  return currentWindowKind() === 'main'
}

export function isWorkspaceWindow(): boolean {
  return currentWindowKind() === 'workspace'
}

export function isProjectWindow(): boolean {
  return currentWindowKind() === 'project'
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

export function currentWindowProjectScope(
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): ProjectWindowScope | undefined {
  if (!isProjectWindow()) {
    return undefined
  }
  const claim = currentWindowProjectClaim(snapshot)
  return claim
    ? { kind: 'project', hostId: claim.hostId, repoId: claim.repoId }
    : { kind: 'pending' }
}

export function useCurrentWindowProjectScope(): ProjectWindowScope | undefined {
  const snapshot = useWindowOwnershipSnapshot()
  return useMemo(() => currentWindowProjectScope(snapshot), [snapshot])
}

/** Stable display number for a window key (Main = 1, secondary windows = 2, 3, ... in claims order). */
export function windowNumberForWindowKey(
  windowKey: string,
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): number | null {
  if (windowKey === MAIN_WINDOW_KEY) {
    return 1
  }
  const index = snapshot.claims.findIndex((entry) => entry.windowKey === windowKey)
  return index !== -1 ? index + 2 : null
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

export function primaryClaimForCurrentWindow(
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): WindowClaim | null {
  const key = currentWindowKey()
  if (key === MAIN_WINDOW_KEY) {
    return null
  }
  return snapshot.claims.find((entry) => entry.windowKey === key)?.claims[0] ?? null
}

export function setWindowOwnershipSnapshot(snapshot: WindowOwnershipSnapshot): void {
  currentSnapshot = isValidOwnershipSnapshot(snapshot) ? snapshot : EMPTY_SNAPSHOT
  notifySnapshotListeners()
}

export function ownerWindowKeyOfProject(
  hostId: ExecutionHostId,
  repoId: string,
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): string {
  for (const entry of snapshot.claims) {
    for (const claim of entry.claims) {
      if (claim.kind === 'project' && claim.hostId === hostId && claim.repoId === repoId) {
        return entry.windowKey
      }
    }
  }
  return MAIN_WINDOW_KEY
}

export async function fetchWindowMoveDestinations(
  item: WindowClaim
): Promise<WindowMoveDestinationsResult | null> {
  if (typeof window === 'undefined' || !window.api?.runtime?.call) {
    return null
  }
  return await callRuntimeRpc<WindowMoveDestinationsResult>(LOCAL_TARGET, 'window.destinations', {
    item
  })
}

export async function claimWindowItem(
  item: WindowClaim,
  target: ClaimTarget
): Promise<ClaimResult> {
  if (typeof window === 'undefined' || !window.api?.runtime?.call) {
    return { ok: false, code: 'target_failed' }
  }
  return await callRuntimeRpc<ClaimResult>(LOCAL_TARGET, 'window.claim', {
    item,
    target,
    cause: 'user',
    select: true
  })
}

export async function releaseWindowItem(windowKey: string, item?: WindowClaim): Promise<boolean> {
  if (typeof window === 'undefined' || !window.api?.runtime?.call) {
    return false
  }
  const result = await callRuntimeRpc<{ ok: boolean }>(LOCAL_TARGET, 'window.release', {
    windowKey,
    ...(item ? { item } : {})
  })
  return result.ok === true
}

export async function focusWindowByKey(windowKey: string): Promise<boolean> {
  if (typeof window === 'undefined' || !window.api?.runtime?.call) {
    return false
  }
  const result = await callRuntimeRpc<{ focused: boolean }>(LOCAL_TARGET, 'window.focus', {
    windowKey
  })
  return result.focused === true
}

export function workspaceRefForRenderer(
  workspaceKey: string,
  executionHostId?: ExecutionHostId | null
): WindowWorkspaceRef {
  if (isWorktreeHostIdentity(workspaceKey)) {
    const parsed = parseWorktreeHostIdentity(workspaceKey)
    if (parsed) {
      return {
        hostId:
          getExecutionHostIdFromWorktreeHostIdentity(parsed) ??
          executionHostId ??
          LOCAL_EXECUTION_HOST_ID,
        workspaceKey: getWorktreeIdFromHostIdentity(parsed)
      }
    }
  }
  return {
    hostId: executionHostId ?? LOCAL_EXECUTION_HOST_ID,
    workspaceKey
  }
}

export function workspaceIdentityForRenderer(
  workspaceKey: string,
  executionHostId?: ExecutionHostId | null
): WorkspaceIdentity {
  const ref = workspaceRefForRenderer(workspaceKey, executionHostId)
  return workspaceIdentityOf(ref.hostId, ref.workspaceKey)
}

export function ownerWindowKeyOfWorkspace(
  workspaceKey: string,
  executionHostId?: ExecutionHostId | null,
  snapshot: WindowOwnershipSnapshot = currentSnapshot
): string {
  const owners = snapshot.ownerByWorkspace
  const identity = workspaceIdentityForRenderer(workspaceKey, executionHostId)
  return owners[identity] ?? MAIN_WINDOW_KEY
}

export function isWorkspaceOwnedByThisWindow(
  workspaceKey: string,
  executionHostId?: ExecutionHostId | null
): boolean {
  const thisKey = currentWindowKey()
  const owners = currentSnapshot.ownerByWorkspace
  // Fast path with one window: empty non-main map means main owns everything.
  if (thisKey === MAIN_WINDOW_KEY && Object.keys(owners).length === 0) {
    return true
  }
  return ownerWindowKeyOfWorkspace(workspaceKey, executionHostId) === thisKey
}

/** Route selection to the workspace's owning window when this window does not own it; returns true if routed elsewhere. */
export function routeWorkspaceSelectionToOwner(
  workspaceKey: string,
  executionHostId?: ExecutionHostId | null
): boolean {
  if (isWorkspaceOwnedByThisWindow(workspaceKey, executionHostId)) {
    return false
  }
  const ref = workspaceRefForRenderer(workspaceKey, executionHostId)
  const select = typeof window !== 'undefined' ? window.api?.ownership?.select : undefined
  if (select) {
    void select(ref, { focus: true }).catch((error: unknown) => {
      console.warn('[ownership] Failed to route workspace selection to owner window:', error)
    })
  }
  return true
}

/** Subscribe to main's ownership snapshot pushes and hydrate on boot. */
export function startWindowOwnershipClientSync(unsubs: (() => void)[]): void {
  const ownership = typeof window !== 'undefined' ? window.api?.ownership : undefined
  if (!ownership) {
    return
  }
  let disposed = false
  let receivedPush = false
  const stopChanged = ownership.onChanged((snapshot) => {
    if (!isValidOwnershipSnapshot(snapshot)) {
      return
    }
    receivedPush = true
    setWindowOwnershipSnapshot(snapshot)
  })
  unsubs.push(() => {
    disposed = true
    stopChanged()
  })
  void ownership
    .get()
    .then((snapshot) => {
      if (!disposed && !receivedPush && isValidOwnershipSnapshot(snapshot)) {
        setWindowOwnershipSnapshot(snapshot)
      }
    })
    .catch(() => {})
}
