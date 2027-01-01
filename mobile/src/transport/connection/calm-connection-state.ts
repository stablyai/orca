import { useEffect, useRef, useState, type RefObject } from 'react'
import {
  CALM_STATUS_IDLE,
  stepCalmStatusReveal,
  type CalmStatusReveal
} from '#shared/remote-runtime/connection-status/calm-status-reveal'
import { recomputeOn } from '../../hooks/recompute-on'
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

// Every count running now, so a screen opened during a drop counts on from when another saw it start.
const counting = new Set<RefObject<{ lastConnectedAt: number | null; reveal: CalmStatusReveal }>>()

/** When the connection made at `lastConnectedAt` dropped; `unseen` where nobody saw it. */
function droppedSince(lastConnectedAt: number | null, unseen: number | null): number | null {
  const seen = [...counting].flatMap(({ current }) =>
    current.lastConnectedAt === lastConnectedAt && current.reveal.downSince !== null
      ? [current.reveal.downSince]
      : []
  )
  return seen.length > 0 ? Math.max(...seen) : unseen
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
  // A drop nobody saw began no earlier than the last connect; erring early exposes real outages promptly.
  const [since] = useState(() => droppedSince(lastConnectedAt, lastConnectedAt))
  const [shown, setShown] = useState(() => ({
    hostId,
    presented: step(CALM_STATUS_IDLE, since).presented
  }))
  let { presented } = shown
  if (shown.hostId !== hostId) {
    // Unseen, it counts from now: when its connection began says nothing of a drop that may be a second old.
    presented = step(CALM_STATUS_IDLE, droppedSince(lastConnectedAt, null)).presented
    setShown({ hostId, presented })
  }
  const [wake, setWake] = useState(0)
  const runRef = useRef({
    hostId,
    lastConnectedAt,
    reveal: CALM_STATUS_IDLE,
    observed: false,
    presented
  })
  useEffect(() => {
    counting.add(runRef)
    return () => void counting.delete(runRef)
  }, [])

  useEffect(() => subscribeAppBackgroundState(() => setWake((count) => count + 1)), [])

  useEffect(() => {
    const run = runRef.current
    const next =
      run.hostId === hostId
        ? step(run.reveal, run.observed ? null : since, run.presented)
        : step(CALM_STATUS_IDLE, droppedSince(lastConnectedAt, null), presented)
    runRef.current = {
      hostId,
      lastConnectedAt,
      reveal: next.next,
      observed: true,
      presented: next.presented
    }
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
  }, [state, lastConnectedAt, since, wake, hostId])
  return presented
}

/** `online` without the short drops a link heals itself, so a list doesn't dim and light up again. */
export function useCalmOnline(
  online: boolean,
  client: Pick<RpcClient, 'getLastConnectedAt'> | null
): boolean {
  const state = online ? 'connected' : 'disconnected'
  const shown = useCalmConnectionState(
    state,
    recomputeOn([state], () => client?.getLastConnectedAt() ?? null)
  )
  return online || shown === 'connected'
}
