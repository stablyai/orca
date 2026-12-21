import type { BridgeInitRoute } from '../../mobile-web-shell/bridge/protocol/bridge-init-route'

// Each mounted shell screen's page stack, for the launch snapshot; and the stacks a relaunch has yet to hand back.
const live = new Map<string, readonly string[]>()
let launched = new Map<string, readonly string[]>()
const listeners = new Set<() => void>()

/** Two servers can run a workspace of the same id, so the screen is its pathname and server. */
export function pageTrailKey(route: BridgeInitRoute): string {
  return JSON.stringify([route.pathname, route.params?.executionHost ?? ''])
}

export function recordPageTrail(key: string, trail: readonly string[] | null): void {
  const held = live.get(key)
  if (trail === null ? held === undefined : held?.join('\n') === trail.join('\n')) {
    return
  }
  if (trail === null) {
    live.delete(key)
  } else {
    live.set(key, trail)
  }
  listeners.forEach((listener) => listener())
}

export function livePageTrails(): Readonly<Record<string, readonly string[]>> {
  return Object.fromEntries(live)
}

export function onPageTrailsChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** The stacks the launch restore is about to mount screens for; any left are dropped with `clearLaunchPageTrails`. */
export function seedLaunchPageTrails(trails: Readonly<Record<string, readonly string[]>>): void {
  launched = new Map(Object.entries(trails))
}

/** Pure, for a render that React may run twice or discard. */
export function peekLaunchPageTrail(key: string): readonly string[] | null {
  return launched.get(key) ?? null
}

/** Once per screen, when it has mounted: a later visit to the same screen starts with no stack. */
export function spendLaunchPageTrail(key: string): void {
  launched.delete(key)
}

export function clearLaunchPageTrails(): void {
  launched.clear()
}
