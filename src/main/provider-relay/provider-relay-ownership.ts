import { forgetProviderRelayOutputEnded } from './provider-relay-agent-capabilities'

type Start = {
  relays: Map<string, number>
  observedOnly: Set<string>
  observed: number
  spawning: number
  unansweredSpawn: boolean
}

// Managed hosts retain only unresolved ownership, even if the adapter or its local sink goes away.
let starts: Map<string | null, Start> | undefined
let spawnRevision = 0
let spawning = 0

export const tracksProviderRelayOwnership = (): boolean => starts !== undefined
export const providerRelaySpawnRevision = (): number | null => (spawning ? null : spawnRevision)

export function trackManagedProviderRelayOwnership(): () => void {
  const active = (starts ??= new Map<string | null, Start>())
  return () => {
    if (starts === active) {
      starts = undefined
    }
  }
}

function startFor(instance: string | null): Start | undefined {
  if (!starts) {
    return undefined
  }
  let start = starts.get(instance)
  if (!start) {
    start = {
      relays: new Map(),
      observedOnly: new Set(),
      observed: 0,
      spawning: 0,
      unansweredSpawn: false
    }
    starts.set(instance, start)
  }
  return start
}

function releaseSettled(instance: string | null, start: Start): void {
  if (
    starts?.get(instance) === start &&
    !start.relays.size &&
    !start.spawning &&
    !start.unansweredSpawn
  ) {
    starts.delete(instance)
  }
}

/** Retain `(instance, relayId)` as observation-only (or owned when `own` is true); settles only while observation-only. */
export function retainProviderRelayObservation(
  instance: string,
  relayId: string,
  own = false
): () => void {
  if (own) {
    retainProviderRelay(instance, relayId)
    return () => {}
  }
  const start = startFor(instance)
  if (!start) {
    return () => {}
  }
  if (!start.relays.has(relayId)) {
    start.observedOnly.add(relayId)
  }
  start.relays.set(relayId, ++start.observed)
  return () => {
    if (starts?.get(instance) === start && start.observedOnly.has(relayId)) {
      settleProviderRelay(instance, relayId)
    }
  }
}

export function retainProviderRelay(instance: string | null, relayId: string): void {
  const start = startFor(instance)
  if (start) {
    start.observedOnly.delete(relayId)
    start.relays.set(relayId, ++start.observed)
  }
}

export function settleProviderRelay(instance: string, relayId: string): void {
  forgetProviderRelayOutputEnded(instance, relayId)
  const start = starts?.get(instance)
  if (start) {
    start.observedOnly.delete(relayId)
    start.relays.delete(relayId)
    releaseSettled(instance, start)
  }
}

/** Removal proof covers just the observation made before the request. */
export function captureProviderRelayObservation(
  instance: string,
  relayId: string
): (() => void) | null {
  const start = starts?.get(instance)
  const observed = start?.relays.get(relayId)
  if (observed === undefined) {
    return null
  }
  return () => {
    if (starts?.get(instance) === start && start?.relays.get(relayId) === observed) {
      settleProviderRelay(instance, relayId)
    }
  }
}

export function beginProviderRelaySpawn(instance: string | null): (unanswered: boolean) => void {
  const start = startFor(instance)
  if (!start) {
    return () => {}
  }
  spawnRevision++
  spawning++
  start.spawning++
  return (unanswered) => {
    spawning--
    start.spawning--
    start.unansweredSpawn ||= unanswered
    releaseSettled(instance, start)
  }
}

/** An authenticated owner can settle observations that predate its inventory request. */
export function captureProviderRelayInventory(
  instance: string
): ((present?: ReadonlySet<string>) => void) | null {
  const start = starts?.get(instance)
  if (!start?.relays.size) {
    return null
  }
  const observed = start.observed
  return (present) => {
    if (starts?.get(instance) !== start) {
      return
    }
    for (const [relayId, noticed] of start.relays) {
      if (noticed <= observed && !present?.has(relayId)) {
        start.observedOnly.delete(relayId)
        start.relays.delete(relayId)
      }
    }
    releaseSettled(instance, start)
  }
}

export function providerRelayStartsCovered(instances: ReadonlySet<string | null>): boolean {
  if (!starts) {
    return true
  }
  for (const instance of starts.keys()) {
    if (!instance || !instances.has(instance)) {
      return false
    }
  }
  return true
}

/** Counts only, for diagnostics: the starts `providerRelayStartsCovered` rejects. */
export function providerRelayUncoveredStarts(instances: ReadonlySet<string | null>): {
  starts: number
  withoutIdentity: number
  relays: number
  pendingSpawns: number
  startsWithUnansweredSpawn: number
} {
  const summary = {
    starts: 0,
    withoutIdentity: 0,
    relays: 0,
    pendingSpawns: 0,
    startsWithUnansweredSpawn: 0
  }
  for (const [instance, start] of starts ?? []) {
    if (instance && instances.has(instance)) {
      continue
    }
    summary.starts++
    summary.withoutIdentity += instance ? 0 : 1
    summary.relays += start.relays.size
    summary.pendingSpawns += start.spawning
    summary.startsWithUnansweredSpawn += start.unansweredSpawn ? 1 : 0
  }
  return summary
}

/** The same daemon atomically fenced spawns and proved it held no relay. */
export function settleRetiredProviderRelayStart(instance: string): void {
  starts?.delete(instance)
}
