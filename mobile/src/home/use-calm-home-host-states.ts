import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import {
  CALM_STATUS_HEALTHY_HOLD_MS,
  CALM_STATUS_IDLE,
  CALM_STATUS_REVEAL_DELAY_MS,
  stepCalmStatusReveal,
  type CalmStatusReveal
} from '../../../src/shared/remote-runtime/connection-status/calm-status-reveal'
import { stepCalmConnectionState } from '../transport/connection/calm-connection-state'
import type { ConnectionState } from '../transport/connection/connection-state'
import {
  getLastBackgroundResumeAt,
  isAppInBackground,
  subscribeAppBackgroundState
} from '../transport/connection/socket-deadline-clock'
import type { HomeHostConnections } from './home-host-connection-projection'
import { createListenerSet } from '../../../src/shared/collections/listener-set'

export type CalmHomeHostStateSnapshot = {
  reveals: Readonly<Record<string, CalmStatusReveal>>
  presented: Record<string, ConnectionState>
  /** Wall-clock deadline when a calmed drop next reveals; null when idle or already revealed. */
  recheckAt: number | null
}

export const EMPTY_CALM_HOME_HOST_STATES: CalmHomeHostStateSnapshot = {
  reveals: {},
  presented: {},
  recheckAt: null
}

const HOME_CONNECTED_HOLD_SCHEDULE = {
  revealDelayMs: CALM_STATUS_REVEAL_DELAY_MS,
  minVisibleMs: 0,
  healthyHoldMs: CALM_STATUS_HEALTHY_HOLD_MS
}

function isImmediateDrop(hostId: string, hostConnections: HomeHostConnections): boolean {
  const connection = hostConnections[hostId]
  if (!connection || connection.pairingRejected) {
    return true
  }
  const reachability = connection.relayHostReachability
  return (
    reachability === 'host-offline' ||
    reachability === 'host-unresponsive' ||
    reachability === 'signed-out' ||
    reachability === 'credential-refused'
  )
}

function sameReveal(a: CalmStatusReveal | undefined, b: CalmStatusReveal): boolean {
  return (
    a !== undefined &&
    a.downSince === b.downSince &&
    a.shownAt === b.shownAt &&
    a.healthySince === b.healthySince
  )
}

/**
 * Calms Home's per-desktop connection states across background suspension and short drops so rows,
 * active agents, and Tasks stay steady while redialing, while still revealing real outages promptly.
 */
export function stepCalmHomeHostStates(
  previous: CalmHomeHostStateSnapshot,
  input: {
    hostStates: Readonly<Record<string, ConnectionState>>
    hostLastConnected: Readonly<Record<string, number | null>>
    hostConnections: HomeHostConnections
    now: number
    background: boolean
    resumedAt: number | null
  }
): CalmHomeHostStateSnapshot {
  const hostIds = Object.keys(input.hostStates)
  const prevReveals = previous.reveals
  const prevPresented = previous.presented
  const nextReveals: Record<string, CalmStatusReveal> = Object.create(null)
  const nextPresented: Record<string, ConnectionState> = Object.create(null)
  let revealsChanged = Object.keys(prevReveals).length !== hostIds.length
  let presentedChanged = Object.keys(prevPresented).length !== hostIds.length
  let nextRecheckAt: number | null = null

  for (const hostId of hostIds) {
    const rawState = input.hostStates[hostId]
    const prevReveal = prevReveals[hostId]
    let reveal: CalmStatusReveal
    let presented: ConnectionState
    if (rawState === 'connected') {
      // Present connected immediately on Home, while preserving healthy-hold so a flapping host cannot reset its grace window.
      const step = stepCalmStatusReveal(
        prevReveal ?? CALM_STATUS_IDLE,
        { down: false, immediate: false, now: input.now },
        HOME_CONNECTED_HOLD_SCHEDULE
      )
      reveal = step.next
      presented = 'connected'
      if (step.recheckInMs !== null) {
        const recheckAt = input.now + step.recheckInMs
        nextRecheckAt = nextRecheckAt === null ? recheckAt : Math.min(nextRecheckAt, recheckAt)
      }
    } else if ((input.hostLastConnected[hostId] ?? null) === null) {
      // A host that has never connected has no prior outage to calm or hold healthy.
      reveal = CALM_STATUS_IDLE
      presented = rawState
    } else {
      const lastConnectedAt = input.hostLastConnected[hostId] ?? null
      const step = stepCalmConnectionState(prevReveal ?? CALM_STATUS_IDLE, {
        state: rawState,
        lastConnectedAt,
        now: input.now,
        since: prevReveal === undefined ? lastConnectedAt : null,
        shown: prevPresented[hostId],
        background: input.background,
        resumedAt: input.resumedAt,
        immediate: isImmediateDrop(hostId, input.hostConnections)
      })
      reveal = step.next
      presented = step.presented
      if (step.recheckInMs !== null) {
        const recheckAt = input.now + step.recheckInMs
        nextRecheckAt = nextRecheckAt === null ? recheckAt : Math.min(nextRecheckAt, recheckAt)
      }
    }
    nextReveals[hostId] = reveal
    nextPresented[hostId] = presented
    if (!sameReveal(prevReveal, reveal)) {
      revealsChanged = true
    }
    if (prevPresented[hostId] !== presented) {
      presentedChanged = true
    }
  }

  if (!revealsChanged && !presentedChanged && previous.recheckAt === nextRecheckAt) {
    return previous
  }
  if (revealsChanged) {
    Object.setPrototypeOf(nextReveals, Object.prototype)
  }
  if (presentedChanged) {
    Object.setPrototypeOf(nextPresented, Object.prototype)
  }
  return {
    reveals: revealsChanged ? nextReveals : prevReveals,
    presented: presentedChanged ? nextPresented : prevPresented,
    recheckAt: nextRecheckAt
  }
}

function sameStates(
  a: Readonly<Record<string, ConnectionState>>,
  b: Readonly<Record<string, ConnectionState>>
): boolean {
  if (a === b) {
    return true
  }
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key])
}

function isConnectionState(value: unknown): value is ConnectionState {
  return (
    value === 'connecting' ||
    value === 'handshaking' ||
    value === 'connected' ||
    value === 'disconnected' ||
    value === 'reconnecting' ||
    value === 'auth-failed'
  )
}

function canCalmHostDrop(
  hostId: string,
  rawState: ConnectionState,
  hostLastConnected: Readonly<Record<string, number | null>>,
  hostConnections: HomeHostConnections
): boolean {
  return (
    rawState !== 'connected' &&
    rawState !== 'auth-failed' &&
    !isImmediateDrop(hostId, hostConnections) &&
    (hostLastConnected[hostId] ?? null) !== null
  )
}

function encodePresentedStates(
  snapshot: CalmHomeHostStateSnapshot,
  hostStates: Readonly<Record<string, ConnectionState>>,
  hostLastConnected: Readonly<Record<string, number | null>>,
  hostConnections: HomeHostConnections
): string {
  const entries: [string, ConnectionState][] = []
  for (const hostId of Object.keys(hostStates)) {
    const rawState = hostStates[hostId]
    const prevReveal = snapshot.reveals[hostId]
    // Calm only healing drops for hosts already tracked without an active revealed outage.
    const calmed =
      prevReveal !== undefined &&
      prevReveal.shownAt === null &&
      canCalmHostDrop(hostId, rawState, hostLastConnected, hostConnections)
    entries.push([hostId, calmed ? 'connected' : rawState])
  }
  return JSON.stringify(entries)
}

function decodePresentedStates(encoded: string): Record<string, ConnectionState> {
  const parsed: unknown = JSON.parse(encoded)
  const record: Record<string, ConnectionState> = Object.create(null)
  if (Array.isArray(parsed)) {
    for (const entry of parsed) {
      if (Array.isArray(entry) && typeof entry[0] === 'string' && isConnectionState(entry[1])) {
        record[entry[0]] = entry[1]
      }
    }
  }
  Object.setPrototypeOf(record, Object.prototype)
  return record
}

type CalmHomeHostInputs = {
  hostStates: Readonly<Record<string, ConnectionState>>
  hostLastConnected: Readonly<Record<string, number | null>>
  hostConnections: HomeHostConnections
  presented: Record<string, ConnectionState>
}

type CalmHomeHostStore = {
  getSnapshot: () => CalmHomeHostStateSnapshot
  subscribe: (listener: () => void) => () => void
  step: () => void
  sync: (inputs: CalmHomeHostInputs) => void
  clearTimer: () => void
}

function createCalmHomeHostStore(
  hostStates: Readonly<Record<string, ConnectionState>>,
  hostLastConnected: Readonly<Record<string, number | null>>,
  hostConnections: HomeHostConnections
): CalmHomeHostStore {
  let snapshot = stepCalmHomeHostStates(EMPTY_CALM_HOME_HOST_STATES, {
    hostStates,
    hostLastConnected,
    hostConnections,
    now: Date.now(),
    background: isAppInBackground(),
    resumedAt: getLastBackgroundResumeAt()
  })
  let latest: CalmHomeHostInputs = {
    hostStates,
    hostLastConnected,
    hostConnections,
    presented: snapshot.presented
  }
  let timer: ReturnType<typeof setTimeout> | null = null
  const listeners = createListenerSet()

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const step = () => {
    clearTimer()
    const now = Date.now()
    const next = stepCalmHomeHostStates(snapshot, {
      hostStates: latest.hostStates,
      hostLastConnected: latest.hostLastConnected,
      hostConnections: latest.hostConnections,
      now,
      background: isAppInBackground(),
      resumedAt: getLastBackgroundResumeAt()
    })
    snapshot = next
    if (!sameStates(latest.presented, next.presented)) {
      latest = { ...latest, presented: next.presented }
      listeners.notify()
    }
    if (next.recheckAt !== null) {
      timer = setTimeout(step, Math.max(0, next.recheckAt - now))
    }
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: listeners.subscribe,
    step,
    sync: (inputs) => {
      latest = inputs
      step()
    },
    clearTimer
  }
}

export function useCalmHomeHostStates(
  hostStates: Readonly<Record<string, ConnectionState>>,
  hostLastConnected: Readonly<Record<string, number | null>>,
  hostConnections: HomeHostConnections
): Record<string, ConnectionState> {
  const [store] = useState(() =>
    createCalmHomeHostStore(hostStates, hostLastConnected, hostConnections)
  )
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot)
  // Project synchronously in render via a primitive key so calmed drops preserve object identity.
  const presentedKey = useMemo(
    () => encodePresentedStates(snapshot, hostStates, hostLastConnected, hostConnections),
    [snapshot, hostStates, hostLastConnected, hostConnections]
  )
  const presented = useMemo(() => decodePresentedStates(presentedKey), [presentedKey])

  useEffect(() => {
    const unsubscribe = subscribeAppBackgroundState(store.step)
    return () => {
      unsubscribe()
      store.clearTimer()
    }
  }, [store])

  // Step in passive effect (after useSyncExternalStore commits its snapshot) without lagging render projection.
  useEffect(() => {
    store.sync({ hostStates, hostLastConnected, hostConnections, presented })
  }, [hostStates, hostLastConnected, hostConnections, presented, store])

  return presented
}
