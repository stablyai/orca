import { BRIDGE_MAX_ROUTE_PARAM_CHARS } from '../mobile-web-shell/bridge/protocol/bridge-caps'
import {
  BRIDGE_OPEN_ROUTE_PARAM,
  type BridgeClearableRouteParam
} from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import type { BridgeInitRoute } from '../mobile-web-shell/bridge/protocol/bridge-init-route'
import { SESSION_PANE_INTENT_PARAM } from '../session/session-pane-intent'
import type {
  HostStackNavigationOptions,
  HostStackRouteTarget
} from './host-stack-navigation-types'
import {
  clearHostStackTargetCancellation,
  markHostStackTargetCancelled,
  resetHostStackTargetCancellationsForTest,
  type PaneTargetKey
} from './host-stack-target-cancellation'

export {
  cancelledHostStackPaneIntentForRoute,
  getHostStackTargetCancellationVersion,
  isHostStackOpenCancelled,
  isHostStackPaneCancelled,
  markHostStackOpenCancelled,
  markHostStackPaneCancelled,
  subscribeHostStackTargetCancellations
} from './host-stack-target-cancellation'

export const HOST_SESSION_ROUTE = '[hostId]/session/[worktreeId]'

type PendingTargetAck = PaneTargetKey & {
  id: number
  openHref: string | null
  settle: (applied: boolean, markCancelled: boolean) => void
}

let nextAckId = 0
const pendingTargetAcks = new Map<number, PendingTargetAck>()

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
  onCancel?: () => void
}): { outcome: Promise<boolean>; cancel: () => void } {
  const { hostId, target, openHref, options, onCancel } = args
  const paneTarget: PaneTargetKey = {
    hostId,
    sessionPathname: hostStackSessionPathname(hostId, target.params.worktreeId ?? ''),
    executionHost: target.params.executionHost ?? '',
    paneKey: target.params.paneKey ?? '',
    paneIntent: target.params[SESSION_PANE_INTENT_PARAM] ?? null
  }
  const markCancelledTargets = (): void => {
    markHostStackTargetCancelled({ hostId, openHref, paneTarget })
    onCancel?.()
  }
  if (isHostStackRequestExpired(options)) {
    markCancelledTargets()
    return { outcome: Promise.resolve(false), cancel: () => {} }
  }
  clearHostStackTargetCancellation({ hostId, openHref, paneTarget })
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
    if (!applied && markCancelled) {
      markCancelledTargets()
    }
    resolveOutcome(applied)
  }
  pendingTargetAcks.set(id, { id, ...paneTarget, openHref, settle })
  cleanupExpiry = armHostStackRequestExpiry(options, () => settle(false, true))
  return { outcome, cancel: () => settle(false, true) }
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
  return (route.params?.[SESSION_PANE_INTENT_PARAM] ?? null) === entry.paneIntent
}

/** Resolves any pending target waiter whose exact session pane and intent were selected by the page. */
export function acknowledgeHostStackTargetPaneApplied(args: {
  hostId: string
  worktreeId: string
  paneKey: string
  paneIntent?: string
  executionHost?: string
}): void {
  if (pendingTargetAcks.size === 0 || args.paneKey === '' || args.worktreeId === '') {
    return
  }
  const sessionPathname = hostStackSessionPathname(args.hostId, args.worktreeId)
  const executionHost = args.executionHost ?? ''
  const paneIntent = args.paneIntent ?? null
  for (const entry of Array.from(pendingTargetAcks.values())) {
    if (
      entry.hostId === args.hostId &&
      entry.sessionPathname === sessionPathname &&
      entry.executionHost === executionHost &&
      entry.paneKey === args.paneKey &&
      entry.paneIntent === paneIntent
    ) {
      entry.settle(true, false)
    }
  }
}

/** Legacy fallback for pageVersion < 6 bundles that clear `open` or `paneKey` without emitting `pane-target-applied`. */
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
  const isHostIndexRoute = args.route.pathname === `/h/${encodeURIComponent(args.hostId)}`
  const routePaneKey = args.route.params?.paneKey
  for (const entry of Array.from(pendingTargetAcks.values())) {
    if (
      entry.hostId === args.hostId &&
      entry.openHref !== null &&
      ((openValue !== undefined && entry.openHref === openValue) ||
        (openValue === undefined && isHostIndexRoute))
    ) {
      entry.settle(false, true)
      continue
    }
    if (
      (routePaneKey === undefined || routePaneKey === entry.paneKey) &&
      matchesSessionRoute(entry, args.hostId, args.route)
    ) {
      entry.settle(false, true)
    }
  }
}

export function resetHostStackTargetAcknowledgementsForTest(): void {
  for (const entry of Array.from(pendingTargetAcks.values())) {
    entry.settle(false, false)
  }
  pendingTargetAcks.clear()
  resetHostStackTargetCancellationsForTest()
}
