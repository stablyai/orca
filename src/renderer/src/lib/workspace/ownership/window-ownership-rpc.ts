import type { WindowClaim } from '../../../../../shared/window-ownership/window-claims'
import type {
  ClaimResult,
  ClaimTarget,
  WindowMoveDestinationsResult
} from '../../../../../shared/window-ownership/window-ownership-contracts'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

export const MENU_WINDOW_DESTINATIONS_TIMEOUT_MS = 250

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
