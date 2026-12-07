import type { BridgeInitRoute } from '../mobile-web-shell/bridge/protocol/bridge-init-route'
import { SESSION_PANE_INTENT_PARAM } from '../session/session-pane-intent'

const MAX_CANCELLED_ENTRIES = 64

export type PaneTargetKey = Readonly<{
  hostId: string
  sessionPathname: string
  executionHost: string
  paneKey: string
  paneIntent: string | null
}>

let cancellationVersion = 0
const cancelledOpenHrefs = new Set<string>()
const cancelledPaneKeys = new Set<string>()
const cancelledPaneIntents = new Set<string>()
const cancelledHostOpenPaneIntents = new Map<string, string>()
const cancellationListeners = new Set<() => void>()

function notifyCancellationListeners(): void {
  cancellationVersion += 1
  for (const listener of Array.from(cancellationListeners)) {
    listener()
  }
}

function addBoundedKey(set: Set<string>, key: string): void {
  set.delete(key)
  set.add(key)
  if (set.size > MAX_CANCELLED_ENTRIES) {
    const oldest = set.values().next().value
    if (oldest !== undefined) {
      set.delete(oldest)
    }
  }
}

function cancelledOpenKey(hostId: string, openHref: string): string {
  return `${hostId}\0${openHref}`
}

function cancelledPaneKey(target: PaneTargetKey): string {
  return `${target.hostId}\0${target.sessionPathname}\0${target.executionHost}\0${target.paneKey}\0${target.paneIntent ?? ''}`
}

function cancelledPaneIntentKey(args: {
  hostId: string
  sessionPathname: string
  executionHost: string
  paneIntent: string
}): string {
  return `${args.hostId}\0${args.sessionPathname}\0${args.executionHost}\0${args.paneIntent}`
}

export function subscribeHostStackTargetCancellations(listener: () => void): () => void {
  cancellationListeners.add(listener)
  return () => cancellationListeners.delete(listener)
}

export function getHostStackTargetCancellationVersion(): number {
  return cancellationVersion
}

export function markHostStackOpenCancelled(hostId: string, openHref: string): void {
  addBoundedKey(cancelledOpenHrefs, cancelledOpenKey(hostId, openHref))
  notifyCancellationListeners()
}

export function isHostStackOpenCancelled(hostId: string, openHref: string): boolean {
  return cancelledOpenHrefs.has(cancelledOpenKey(hostId, openHref))
}

export function markHostStackPaneCancelled(target: PaneTargetKey): void {
  if (target.paneKey === '' && !target.paneIntent) {
    return
  }
  if (target.paneKey !== '') {
    addBoundedKey(cancelledPaneKeys, cancelledPaneKey(target))
  }
  if (target.paneIntent) {
    addBoundedKey(
      cancelledPaneIntents,
      cancelledPaneIntentKey({
        hostId: target.hostId,
        sessionPathname: target.sessionPathname,
        executionHost: target.executionHost,
        paneIntent: target.paneIntent
      })
    )
  }
  notifyCancellationListeners()
}

export function markHostStackTargetCancelled(args: {
  hostId: string
  openHref: string | null
  paneTarget: PaneTargetKey
}): void {
  const { hostId, openHref, paneTarget } = args
  if (openHref !== null) {
    addBoundedKey(cancelledOpenHrefs, cancelledOpenKey(hostId, openHref))
    if (paneTarget.paneIntent) {
      cancelledHostOpenPaneIntents.set(hostId, paneTarget.paneIntent)
    }
  }
  if (paneTarget.paneKey !== '' || paneTarget.paneIntent) {
    markHostStackPaneCancelled(paneTarget)
  } else if (openHref !== null) {
    notifyCancellationListeners()
  }
}

export function clearHostStackTargetCancellation(args: {
  hostId: string
  openHref: string | null
  paneTarget: PaneTargetKey
}): void {
  const { hostId, openHref, paneTarget } = args
  let cleared = false
  if (openHref !== null) {
    cleared = cancelledOpenHrefs.delete(cancelledOpenKey(hostId, openHref)) || cleared
    cleared = cancelledHostOpenPaneIntents.delete(hostId) || cleared
  }
  if (paneTarget.paneKey !== '') {
    cleared = cancelledPaneKeys.delete(cancelledPaneKey(paneTarget)) || cleared
  }
  if (paneTarget.paneIntent) {
    cleared =
      cancelledPaneIntents.delete(
        cancelledPaneIntentKey({
          hostId: paneTarget.hostId,
          sessionPathname: paneTarget.sessionPathname,
          executionHost: paneTarget.executionHost,
          paneIntent: paneTarget.paneIntent
        })
      ) || cleared
  }
  if (cleared) {
    notifyCancellationListeners()
  }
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

export function cancelledHostStackPaneIntentForRoute(args: {
  hostId: string
  route: BridgeInitRoute
}): string | null {
  const routeIntent = args.route.params?.[SESSION_PANE_INTENT_PARAM]
  if (routeIntent) {
    const key = cancelledPaneIntentKey({
      hostId: args.hostId,
      sessionPathname: args.route.pathname,
      executionHost: args.route.params?.executionHost ?? '',
      paneIntent: routeIntent
    })
    return cancelledPaneIntents.has(key) ? routeIntent : null
  }
  if (args.route.pathname === `/h/${encodeURIComponent(args.hostId)}`) {
    return cancelledHostOpenPaneIntents.get(args.hostId) ?? null
  }
  return null
}

export function resetHostStackTargetCancellationsForTest(): void {
  cancelledOpenHrefs.clear()
  cancelledPaneKeys.clear()
  cancelledPaneIntents.clear()
  cancelledHostOpenPaneIntents.clear()
}
