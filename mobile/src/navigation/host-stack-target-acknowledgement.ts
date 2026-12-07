import { BRIDGE_MAX_ROUTE_PARAM_CHARS } from '../mobile-web-shell/bridge/protocol/bridge-caps'
import { BRIDGE_OPEN_ROUTE_PARAM } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import type { BridgeInitRoute } from '../mobile-web-shell/bridge/protocol/bridge-init-route'
import { SESSION_PANE_INTENT_PARAM } from '../session/session-pane-intent'
import type {
  HostStackNavigationOptions,
  HostStackRouteTarget
} from './host-stack-navigation-types'

export const HOST_SESSION_ROUTE = '[hostId]/session/[worktreeId]'

const MAX_CANCELLED_ENTRIES = 64

type PaneTargetKey = Readonly<{
  hostId: string
  sessionPathname: string
  executionHost: string
  paneKey: string
  paneIntent: string | null
}>

type PendingTargetAck = PaneTargetKey & {
  id: number
  openHref: string | null
  settle: (applied: boolean, markCancelled: boolean) => void
}

let nextAckId = 0
let cancellationVersion = 0
const pendingTargetAcks = new Map<number, PendingTargetAck>()
const cancelledOpenHrefs = new Set<string>()
const cancelledPaneKeys = new Set<string>()
const cancellationListeners = new Set<() => void>()

function addCancelledKey(set: Set<string>, key: string): void {
  set.delete(key)
  set.add(key)
  if (set.size > MAX_CANCELLED_ENTRIES) {
    const oldest = set.values().next().value
    if (oldest !== undefined) {
      set.delete(oldest)
    }
  }
  cancellationVersion += 1
  for (const listener of Array.from(cancellationListeners)) {
    listener()
  }
}

function cancelledOpenKey(hostId: string, openHref: string): string {
  return `${hostId}\0${openHref}`
}

function cancelledPaneKey(target: PaneTargetKey): string {
  return `${target.hostId}\0${target.sessionPathname}\0${target.executionHost}\0${target.paneKey}\0${target.paneIntent ?? ''}`
}

export function subscribeHostStackTargetCancellations(listener: () => void): () => void {
  cancellationListeners.add(listener)
  return () => cancellationListeners.delete(listener)
}

export function getHostStackTargetCancellationVersion(): number {
  return cancellationVersion
}

export function markHostStackOpenCancelled(hostId: string, openHref: string): void {
  addCancelledKey(cancelledOpenHrefs, cancelledOpenKey(hostId, openHref))
}

export function isHostStackOpenCancelled(hostId: string, openHref: string): boolean {
  return cancelledOpenHrefs.has(cancelledOpenKey(hostId, openHref))
}

export function markHostStackPaneCancelled(target: PaneTargetKey): void {
  if (target.paneKey === '') {
    return
  }
  addCancelledKey(cancelledPaneKeys, cancelledPaneKey(target))
}

export function isHostStackPaneCancelled(args: {
  hostId: string
  route: BridgeInitRoute
}): boolean {
  const paneKey = args.route.params?.paneKey
  if (!paneKey) {
    return false
  }
  return cancelledPaneKeys.has(
    cancelledPaneKey({
      hostId: args.hostId,
      sessionPathname: args.route.pathname,
      executionHost: args.route.params?.executionHost ?? '',
      paneKey,
      paneIntent: args.route.params?.[SESSION_PANE_INTENT_PARAM] ?? null
    })
  )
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
    if (openHref !== null) {
      markHostStackOpenCancelled(hostId, openHref)
    }
    markHostStackPaneCancelled(paneTarget)
    onCancel?.()
  }
  if (isHostStackRequestExpired(options)) {
    markCancelledTargets()
    return { outcome: Promise.resolve(false), cancel: () => {} }
  }
  if (openHref !== null) {
    cancelledOpenHrefs.delete(cancelledOpenKey(hostId, openHref))
  }
  if (paneTarget.paneKey !== '') {
    cancelledPaneKeys.delete(cancelledPaneKey(paneTarget))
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
  cancelledOpenHrefs.clear()
  cancelledPaneKeys.clear()
}
