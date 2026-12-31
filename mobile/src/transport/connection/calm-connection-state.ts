import { useEffect, useRef, useState } from 'react'
import {
  CALM_STATUS_IDLE,
  stepCalmStatusReveal,
  type CalmStatusReveal
} from '#shared/remote-runtime/connection-status/calm-status-reveal'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { ConnectionState } from './connection-state'
import {
  getLastBackgroundResumeAt,
  isAppInBackground,
  subscribeAppBackgroundState
} from './socket-deadline-clock'

// Hide short drops after a successful connection; show initial connects and refused pairings immediately.
export function stepCalmConnectionState(
  previous: CalmStatusReveal,
  input: {
    state: ConnectionState
    lastConnectedAt: number | null
    now: number
    /** On mount the drop already happened unseen; it began no earlier than the last connect. */
    since?: number | null
    shown?: ConnectionState
    background?: boolean
    resumedAt?: number | null
    /** Confirmed non-healing drops (manual disconnect, pairing refusal, host-offline) reveal immediately. */
    immediate?: boolean
  }
): { next: CalmStatusReveal; presented: ConnectionState; recheckInMs: number | null } {
  // Why 'disconnected' waits too: an app suspend publishes it and the resume redials at once.
  const healing =
    !input.immediate && input.state !== 'auth-failed' && input.lastConnectedAt !== null
  // Background drops must not burn the foreground calm window, but an already-visible outage stays visible.
  if (healing && input.background && previous.shownAt === null) {
    return { next: CALM_STATUS_IDLE, presented: 'connected', recheckInMs: null }
  }
  const resumedAt = healing && previous.shownAt === null ? (input.resumedAt ?? null) : null
  const effectivePrevious =
    resumedAt !== null && previous.downSince !== null && previous.downSince < resumedAt
      ? CALM_STATUS_IDLE
      : previous
  const effectiveSince =
    input.since != null && resumedAt !== null ? Math.max(input.since, resumedAt) : input.since
  const step = stepCalmStatusReveal(effectivePrevious, {
    down: input.state !== 'connected',
    immediate: !healing,
    now: input.now,
    since: effectiveSince
  })
  return {
    next: step.next,
    presented: !step.visible
      ? 'connected'
      : input.state !== 'connected'
        ? input.state
        : (input.shown ?? 'connected'),
    recheckInMs: step.recheckInMs
  }
}

/** `hostId` where the computer can change under the hook: the drop of one says nothing of the next. */
export function useCalmConnectionState(
  state: ConnectionState,
  lastConnectedAt: number | null,
  hostId?: string
): ConnectionState {
  const step = (previous: CalmStatusReveal, since: number | null, shown?: ConnectionState) =>
    stepCalmConnectionState(previous, {
      state,
      lastConnectedAt,
      now: Date.now(),
      since,
      shown,
      background: isAppInBackground(),
      resumedAt: getLastBackgroundResumeAt()
    })
  const [shown, setShown] = useState(() => ({
    hostId,
    // Use last connect for unseen mount-time drops; erring early exposes real outages promptly.
    presented: step(CALM_STATUS_IDLE, lastConnectedAt).presented
  }))
  let { presented } = shown
  if (shown.hostId !== hostId) {
    // Counted from now: when its connection began says nothing of a drop that may be a second old.
    presented = step(CALM_STATUS_IDLE, null).presented
    setShown({ hostId, presented })
  }
  const [wake, setWake] = useState(0)
  const runRef = useRef({ hostId, reveal: CALM_STATUS_IDLE, observed: false, presented })

  useEffect(() => subscribeAppBackgroundState(() => setWake((count) => count + 1)), [])

  useEffect(() => {
    if (runRef.current.hostId !== hostId) {
      runRef.current = { hostId, reveal: CALM_STATUS_IDLE, observed: true, presented }
    }
    const run = runRef.current
    const next = step(run.reveal, run.observed ? null : lastConnectedAt, run.presented)
    runRef.current = { hostId, reveal: next.next, observed: true, presented: next.presented }
    setShown((last) =>
      last.presented === next.presented && last.hostId === hostId
        ? last
        : { hostId, presented: next.presented }
    )
    if (next.recheckInMs === null) {
      return
    }
    const timer = setTimeout(() => setWake((count) => count + 1), Math.max(0, next.recheckInMs))
    return () => clearTimeout(timer)
  }, [state, lastConnectedAt, wake, hostId])
  return presented
}

/** `online` without the short drops a link heals itself, so a list doesn't dim and light up again. */
export function useCalmOnline(
  online: boolean,
  client: Pick<RpcClient, 'getLastConnectedAt'> | null
): boolean {
  const state = online ? 'connected' : 'disconnected'
  const shown = useCalmConnectionState(state, client?.getLastConnectedAt() ?? null)
  return online || shown === 'connected'
}
