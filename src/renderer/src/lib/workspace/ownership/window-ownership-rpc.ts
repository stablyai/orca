import type {
  WindowClaim,
  WindowOwnershipSnapshot
} from '../../../../../shared/window-ownership/window-claims'
import { isValidOwnershipSnapshot } from './window-ownership-snapshot-queries'
import type {
  WindowDropPoint,
  ClaimResult,
  ClaimTarget
} from '../../../../../shared/window-ownership/window-ownership-contracts'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

export async function claimWindowItem(
  item: WindowClaim,
  target: ClaimTarget,
  options?: {
    readonly select?: boolean
    readonly dropPoint?: WindowDropPoint
    readonly sourceWindowKey?: string
  }
): Promise<ClaimResult> {
  if (typeof window === 'undefined' || !window.api?.runtime?.call) {
    return { ok: false, code: 'target_failed' }
  }
  return await callRuntimeRpc<ClaimResult>(LOCAL_TARGET, 'window.claim', {
    item,
    target,
    cause: 'user',
    ...(options?.dropPoint ? { dropPoint: options.dropPoint } : {}),
    ...(options?.sourceWindowKey ? { sourceWindowKey: options.sourceWindowKey } : {}),
    select: options?.select ?? true
  })
}

export async function claimWindowItems(
  items: readonly WindowClaim[],
  target: ClaimTarget,
  options?: {
    readonly select?: boolean
    readonly dropPoint?: WindowDropPoint
    readonly sourceWindowKey?: string
  }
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
    ...(options?.dropPoint ? { dropPoint: options.dropPoint } : {}),
    ...(options?.sourceWindowKey ? { sourceWindowKey: options.sourceWindowKey } : {}),
    select: options?.select ?? true
  })
}

export async function releaseWindowItem(
  windowKey: string,
  item?: WindowClaim,
  options?: { readonly select?: boolean }
): Promise<boolean> {
  if (typeof window === 'undefined' || !window.api?.runtime?.call) {
    return false
  }
  const result = await callRuntimeRpc<{ ok: boolean }>(LOCAL_TARGET, 'window.release', {
    windowKey,
    ...(item ? { item } : {}),
    ...options
  })
  return result.ok === true
}

export async function releaseWindowItemToTarget(
  windowKey: string,
  item: WindowClaim,
  options: {
    readonly targetWindowKey: string
    readonly sourceWindowKey?: string
    readonly select?: boolean
  }
): Promise<ClaimResult> {
  if (typeof window === 'undefined' || !window.api?.runtime?.call) {
    return { ok: false, code: 'target_failed' }
  }
  return await callRuntimeRpc<ClaimResult>(LOCAL_TARGET, 'window.release', {
    windowKey,
    item,
    targetWindowKey: options.targetWindowKey,
    ...(options.sourceWindowKey ? { sourceWindowKey: options.sourceWindowKey } : {}),
    select: options.select ?? true
  })
}

export async function releaseWindowItems(
  items: readonly WindowClaim[],
  sourceWindowKey?: string
): Promise<boolean> {
  if (typeof window === 'undefined' || !window.api?.runtime?.call) {
    return false
  }
  if (items.length === 0) {
    return true
  }
  const result = await callRuntimeRpc<{ ok: boolean }>(LOCAL_TARGET, 'window.release', {
    items,
    ...(sourceWindowKey ? { sourceWindowKey } : {})
  })
  return result.ok === true
}

export async function releaseWindowItemsToTarget(
  items: readonly WindowClaim[],
  options: {
    readonly targetWindowKey: string
    readonly sourceWindowKey?: string
    readonly select?: boolean
  }
): Promise<ClaimResult> {
  if (typeof window === 'undefined' || !window.api?.runtime?.call) {
    return { ok: false, code: 'target_failed' }
  }
  if (items.length === 0) {
    return { ok: false, code: 'item_not_found' }
  }
  return await callRuntimeRpc<ClaimResult>(LOCAL_TARGET, 'window.release', {
    items,
    targetWindowKey: options.targetWindowKey,
    ...(options.sourceWindowKey ? { sourceWindowKey: options.sourceWindowKey } : {}),
    select: options.select ?? true
  })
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

let initialOwnershipSync = Promise.resolve()

export function waitForInitialOwnershipSync(): Promise<void> {
  return initialOwnershipSync
}

/** Subscribe to main's ownership snapshot pushes and hydrate on boot. */
export function attachWindowOwnershipClientSync(
  unsubs: (() => void)[],
  applySnapshot: (snapshot: WindowOwnershipSnapshot) => void
): void {
  const ownership = typeof window !== 'undefined' ? window.api?.ownership : undefined
  if (!ownership) {
    initialOwnershipSync = Promise.resolve()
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
  initialOwnershipSync = ownership
    .get()
    .then((snapshot) => {
      if (!disposed && !receivedPush && isValidOwnershipSnapshot(snapshot)) {
        applySnapshot(snapshot)
      }
    })
    .catch(() => {})
}
