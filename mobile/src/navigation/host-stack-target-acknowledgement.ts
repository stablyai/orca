import { BRIDGE_MAX_ROUTE_PARAM_CHARS } from '../mobile-web-shell/bridge/protocol/bridge-caps'
import {
  BRIDGE_OPEN_ROUTE_PARAM,
  type BridgeClearableRouteParam
} from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import type { BridgeInitRoute } from '../mobile-web-shell/bridge/protocol/bridge-init-route'
import type {
  HostStackNavigationOptions,
  HostStackRouteTarget
} from './host-stack-navigation-types'

export const HOST_SESSION_ROUTE = '[hostId]/session/[worktreeId]'

const MAX_CANCELLED_OPEN_ENTRIES = 64

type PendingTargetAck = {
  id: number
  hostId: string
  sessionPathname: string
  paneKey: string
  paneIntent: string | null
  executionHost: string
  openHref: string | null
  settle: (applied: boolean, markCancelled: boolean) => void
}

let nextAckId = 0
const pendingTargetAcks = new Map<number, PendingTargetAck>()
const cancelledOpenHrefs = new Set<string>()

function cancelledOpenKey(hostId: string, openHref: string): string {
  return `${hostId}\0${openHref}`
}

export function markHostStackOpenCancelled(hostId: string, openHref: string): void {
  const key = cancelledOpenKey(hostId, openHref)
  cancelledOpenHrefs.delete(key)
  cancelledOpenHrefs.add(key)
  if (cancelledOpenHrefs.size > MAX_CANCELLED_OPEN_ENTRIES) {
    const oldest = cancelledOpenHrefs.values().next().value
    if (oldest !== undefined) {
      cancelledOpenHrefs.delete(oldest)
    }
  }
}

export function isHostStackOpenCancelled(hostId: string, openHref: string): boolean {
  return cancelledOpenHrefs.has(cancelledOpenKey(hostId, openHref))
}

export function hostStackSessionPathname(hostId: string, worktreeId: string): string {
  return `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(worktreeId)}`
}

// The host screen hands this to its page (`open`), which resolves it through Expo's linking as an in-page tap would; null when it can't fit the param.
export function sessionOpenHref(target: HostStackRouteTarget): string | null {
  const { hostId = '', worktreeId = '', ...query } = target.params
  const search = Object.entries(query)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&')
  const href = `${hostStackSessionPathname(hostId, worktreeId)}${search === '' ? '' : `?${search}`}`
  return href.length <= BRIDGE_MAX_ROUTE_PARAM_CHARS ? href : null
}

export function requiresHostStackTargetAcknowledgement(target: HostStackRouteTarget): boolean {
  return target.name === HOST_SESSION_ROUTE && Boolean(target.params.paneKey)
}

export function isHostStackRequestExpired(options?: HostStackNavigationOptions): boolean {
  return (
    Boolean(options?.signal?.aborted) ||
    (options?.deadline !== undefined && Date.now() >= options.deadline)
  )
}

export function armHostStackRequestExpiry(
  options: HostStackNavigationOptions | undefined,
  onExpire: () => void
): () => void {
  let active = true
  let timer: ReturnType<typeof setTimeout> | null = null
  let removeAbort = (): void => {}
  const cleanup = (): void => {
    active = false
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    removeAbort()
    removeAbort = () => {}
  }
  const fire = (): void => {
    if (!active) {
      return
    }
    cleanup()
    onExpire()
  }
  if (options?.signal) {
    if (options.signal.aborted) {
      fire()
      return () => {}
    }
    options.signal.addEventListener('abort', fire, { once: true })
    removeAbort = () => options.signal?.removeEventListener('abort', fire)
  }
  if (options?.deadline !== undefined) {
    const remainingMs = options.deadline - Date.now()
    if (remainingMs <= 0) {
      fire()
      return () => {}
    }
    timer = setTimeout(fire, remainingMs)
  }
  return cleanup
}

export function createHostStackTargetAckWaiter(args: {
  hostId: string
  target: HostStackRouteTarget
  openHref: string | null
  options?: HostStackNavigationOptions
}): { outcome: Promise<boolean>; cancel: () => void } {
  const { hostId, target, openHref, options } = args
  if (isHostStackRequestExpired(options)) {
    if (openHref !== null) {
      markHostStackOpenCancelled(hostId, openHref)
    }
    return { outcome: Promise.resolve(false), cancel: () => {} }
  }
  if (openHref !== null) {
    cancelledOpenHrefs.delete(cancelledOpenKey(hostId, openHref))
  }
  const id = ++nextAckId
  let settled = false
  let cleanupExpiry = (): void => {}
  let resolveOutcome = (_applied: boolean): void => {}
  const outcome = new Promise<boolean>((resolve) => {
    resolveOutcome = resolve
  })
  const settle = (applied: boolean, markCancelled: boolean): void => {
    if (settled) {
      return
    }
    settled = true
    pendingTargetAcks.delete(id)
    cleanupExpiry()
    if (!applied && markCancelled && openHref !== null) {
      markHostStackOpenCancelled(hostId, openHref)
    }
    resolveOutcome(applied)
  }
  const entry: PendingTargetAck = {
    id,
    hostId,
    sessionPathname: hostStackSessionPathname(hostId, target.params.worktreeId ?? ''),
    paneKey: target.params.paneKey ?? '',
    paneIntent: target.params.paneIntent ?? null,
    executionHost: target.params.executionHost ?? '',
    openHref,
    settle
  }
  pendingTargetAcks.set(id, entry)
  cleanupExpiry = armHostStackRequestExpiry(options, () => settle(false, true))
  return {
    outcome,
    cancel: () => settle(false, true)
  }
}

function matchesSessionRoute(
  entry: PendingTargetAck,
  hostId: string,
  route: BridgeInitRoute
): boolean {
  if (entry.hostId !== hostId || route.pathname !== entry.sessionPathname) {
    return false
  }
  if ((route.params?.executionHost ?? '') !== entry.executionHost) {
    return false
  }
  return entry.paneIntent === null || route.params?.paneIntent === entry.paneIntent
}

/** Resolves any pending target waiter whose exact `open` href or session `paneKey` was applied by the page. */
export function acknowledgeHostStackTargetFromRouteParamClear(args: {
  hostId: string
  route: BridgeInitRoute
  param: BridgeClearableRouteParam
  value: string
}): void {
  if (pendingTargetAcks.size === 0 || args.value === '') {
    return
  }
  for (const entry of Array.from(pendingTargetAcks.values())) {
    if (
      args.param === BRIDGE_OPEN_ROUTE_PARAM &&
      entry.hostId === args.hostId &&
      entry.openHref !== null &&
      entry.openHref === args.value
    ) {
      entry.settle(true, false)
      continue
    }
    if (
      args.param === 'paneKey' &&
      args.value === entry.paneKey &&
      matchesSessionRoute(entry, args.hostId, args.route)
    ) {
      entry.settle(true, false)
    }
  }
}

/** Rejects any pending target waiter bound to a shell route that failed, went offline, or was refused. */
export function failHostStackTargetForRoute(args: {
  hostId: string
  route: BridgeInitRoute
}): void {
  if (pendingTargetAcks.size === 0) {
    return
  }
  const openValue = args.route.params?.[BRIDGE_OPEN_ROUTE_PARAM]
  for (const entry of Array.from(pendingTargetAcks.values())) {
    if (
      entry.hostId === args.hostId &&
      entry.openHref !== null &&
      openValue !== undefined &&
      entry.openHref === openValue
    ) {
      entry.settle(false, false)
      continue
    }
    if (
      args.route.params?.paneKey === entry.paneKey &&
      matchesSessionRoute(entry, args.hostId, args.route)
    ) {
      entry.settle(false, false)
    }
  }
}

export function resetHostStackTargetAcknowledgementsForTest(): void {
  for (const entry of Array.from(pendingTargetAcks.values())) {
    entry.settle(false, false)
  }
  pendingTargetAcks.clear()
  cancelledOpenHrefs.clear()
}
