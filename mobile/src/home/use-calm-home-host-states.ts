import { useEffect, useLayoutEffect, useRef, useState } from 'react'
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

export function useCalmHomeHostStates(
  hostStates: Readonly<Record<string, ConnectionState>>,
  hostLastConnected: Readonly<Record<string, number | null>>,
  hostConnections: HomeHostConnections
): Record<string, ConnectionState> {
  const [wake, setWake] = useState(0)
  const snapshotRef = useRef<CalmHomeHostStateSnapshot>(EMPTY_CALM_HOME_HOST_STATES)
  const [presented, setPresented] = useState<Record<string, ConnectionState>>(
    () =>
      stepCalmHomeHostStates(EMPTY_CALM_HOME_HOST_STATES, {
        hostStates,
        hostLastConnected,
        hostConnections,
        now: Date.now(),
        background: isAppInBackground(),
        resumedAt: getLastBackgroundResumeAt()
      }).presented
  )

  useEffect(() => subscribeAppBackgroundState(() => setWake((count) => count + 1)), [])

  // Step before paint so immediate transitions (connect, manual disconnect, auth failure) never lag a frame.
  useLayoutEffect(() => {
    const now = Date.now()
    const next = stepCalmHomeHostStates(snapshotRef.current, {
      hostStates,
      hostLastConnected,
      hostConnections,
      now,
      background: isAppInBackground(),
      resumedAt: getLastBackgroundResumeAt()
    })
    snapshotRef.current = next
    setPresented((previous) => (sameStates(previous, next.presented) ? previous : next.presented))
    if (next.recheckAt === null) {
      return
    }
    const timer = setTimeout(() => setWake((count) => count + 1), Math.max(0, next.recheckAt - now))
    return () => clearTimeout(timer)
  }, [hostStates, hostLastConnected, hostConnections, wake])

  return presented
}
