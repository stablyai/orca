import { projectGroupIdFromRepoId } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  MAIN_WINDOW_KEY,
  type WindowClaim,
  type WindowOwnershipSnapshot
} from '../../../../../shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { isValidOwnershipSnapshot } from './window-ownership-snapshot-queries'
import type {
  ClaimResult,
  ClaimTarget,
  WindowMoveDestinationsResult
} from '../../../../../shared/window-ownership/window-ownership-contracts'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

export const MENU_WINDOW_DESTINATIONS_TIMEOUT_MS = 250

/** Fast path when only Main is open and the item cannot be a bot home or folder project group. */
export function resolveImmediateSingleWindowMoveDestinations(
  item: WindowClaim,
  snapshot: WindowOwnershipSnapshot,
  options: { readonly hydrated: boolean; readonly isMainWindow: boolean }
): WindowMoveDestinationsResult | null {
  if (
    typeof window === 'undefined' ||
    !window.api?.runtime?.call ||
    !options.hydrated ||
    !options.isMainWindow ||
    snapshot.claims.length > 0
  ) {
    return null
  }
  if (item.kind === 'workspace') {
    if (
      item.workspaceKey === FLOATING_TERMINAL_WORKTREE_ID ||
      parseWorkspaceKey(item.workspaceKey)?.type === 'folder'
    ) {
      return null
    }
    return {
      currentOwnerWindowKey: MAIN_WINDOW_KEY,
      canOpenInNewWindow: true,
      destinations: []
    }
  }
  if (item.kind === 'project') {
    if (projectGroupIdFromRepoId(item.repoId) !== null) {
      return null
    }
    return {
      currentOwnerWindowKey: MAIN_WINDOW_KEY,
      canOpenInNewWindow: true,
      destinations: []
    }
  }
  return null
}

export async function fetchWindowMoveDestinations(
  item: WindowClaim,
  options?: { readonly timeoutMs?: number }
): Promise<WindowMoveDestinationsResult | null> {
  if (typeof window === 'undefined' || !window.api?.runtime?.call) {
    return null
  }
  const rpcPromise = callRuntimeRpc<WindowMoveDestinationsResult>(
    LOCAL_TARGET,
    'window.destinations',
    { item }
  )
  const timeoutMs = options?.timeoutMs
  if (timeoutMs === undefined || timeoutMs <= 0) {
    return await rpcPromise
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeoutPromise = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs)
  })
  try {
    return await Promise.race([rpcPromise, timeoutPromise])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
    // Swallow any late rejection after the timeout wins so the menu never emits an unhandled rejection.
    void rpcPromise.catch(() => {})
  }
}

export async function claimWindowItem(
  item: WindowClaim,
  target: ClaimTarget,
  options?: { readonly select?: boolean }
): Promise<ClaimResult> {
  if (typeof window === 'undefined' || !window.api?.runtime?.call) {
    return { ok: false, code: 'target_failed' }
  }
  return await callRuntimeRpc<ClaimResult>(LOCAL_TARGET, 'window.claim', {
    item,
    target,
    cause: 'user',
    select: options?.select ?? true
  })
}

export async function claimWindowItems(
  items: readonly WindowClaim[],
  target: ClaimTarget,
  options?: { readonly select?: boolean }
): Promise<ClaimResult> {
  if (typeof window === 'undefined' || !window.api?.runtime?.call) {
    return { ok: false, code: 'target_failed' }
  }
  if (items.length === 0) {
    return { ok: false, code: 'item_not_found' }
  }
  if (items.length === 1) {
    return await claimWindowItem(items[0], target, options)
  }
  return await callRuntimeRpc<ClaimResult>(LOCAL_TARGET, 'window.claim', {
    items,
    target,
    cause: 'user',
    select: options?.select ?? true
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

export async function releaseWindowItems(items: readonly WindowClaim[]): Promise<boolean> {
  if (typeof window === 'undefined' || !window.api?.runtime?.call) {
    return false
  }
  if (items.length === 0) {
    return true
  }
  const result = await callRuntimeRpc<{ ok: boolean }>(LOCAL_TARGET, 'window.release', {
    items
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

/** Subscribe to main's ownership snapshot pushes and hydrate on boot. */
export function attachWindowOwnershipClientSync(
  unsubs: (() => void)[],
  applySnapshot: (snapshot: WindowOwnershipSnapshot) => void
): void {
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
    applySnapshot(snapshot)
  })
  unsubs.push(() => {
    disposed = true
    stopChanged()
  })
  void ownership
    .get()
    .then((snapshot) => {
      if (!disposed && !receivedPush && isValidOwnershipSnapshot(snapshot)) {
        applySnapshot(snapshot)
      }
    })
    .catch(() => {})
}
