import { withReconnectJitter } from '../../../../../../../shared/network/reconnect-jitter'
import { SHARED_CONTROL_IDLE_ONLY_RECONNECT_DELAYS_MS as SLOW_DELAYS_MS } from '../../../../../../../shared/remote-runtime/control/remote-runtime-shared-control-reconnect'
import {
  REMOTE_RUNTIME_SLOW_RETRY_DRAIN_MS,
  REMOTE_RUNTIME_SLOW_RETRY_GIVE_UP_MS
} from './remote-runtime-pty-recovery-limits'

export type HostSlowRetryStatus = 'latched' | 'probing' | 'active' | 'recovered' | 'gone'

/** Ties a pane to its host's slow retry after the cutoff; without it the latch waits for an outside trigger. */
export type RemoteRuntimePtySlowRetry = {
  hostId: string
  /** False for anything a retry cannot fix by itself: a closed terminal, a refusal, a stopped host. */
  canProbe: () => boolean
  /** Replays the pane's attach when the latch kept no parked retry. */
  replay: (epoch: number) => void
}

export type HostSlowRetryMember = {
  readonly slowRetryStatus: HostSlowRetryStatus
  probeAfterDeadline(): boolean
  abandonProbe(): void
  slowRetryStandingChanged(): void
}

type HostSlowRetry = {
  /** Panes that latched during this outage and have not settled since. */
  outage: Set<HostSlowRetryMember>
  latched: Set<HostSlowRetryMember>
  lastProbed: HostSlowRetryMember | null
  /** The host proved reachable, so the rest follow one at a time until one gets no answer. */
  draining: boolean
  lastProbeAnswered: boolean
  timer: ReturnType<typeof setTimeout> | null
  dueAt: number | null
  attempt: number
  startedAt: number | null
  gaveUp: boolean
}

// Why per host: N latched panes share one outage, so they share one timer and one attempt per tick.
const hosts = new Map<string, HostSlowRetry>()

function windowHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

function stopTimer(host: HostSlowRetry): void {
  if (host.timer) {
    clearTimeout(host.timer)
    host.timer = null
  }
}

function onVisibilityChange(): void {
  for (const host of hosts.values()) {
    // Why dueAt survives: a window shown again owes the attempt it skipped, not a fresh wait.
    if (windowHidden()) {
      stopTimer(host)
      // Why: an attempt in flight would keep polling the host from a window nobody sees.
      host.lastProbed?.abandonProbe()
    } else {
      arm(host)
    }
  }
}

function watchVisibility(watch: boolean): void {
  if (typeof document === 'undefined') {
    return
  }
  if (watch) {
    document.addEventListener?.('visibilitychange', onVisibilityChange)
  } else {
    document.removeEventListener?.('visibilitychange', onVisibilityChange)
  }
}

function arm(host: HostSlowRetry): void {
  if (host.latched.size === 0 || host.gaveUp) {
    stopTimer(host)
    host.dueAt = null
    return
  }
  const now = Date.now()
  // Why before the hidden check: the give-up budget measures the outage, not the time the window was shown.
  host.startedAt ??= now
  // Why: a drain continues only once the pane before it has attached.
  const drainProbeInFlight = host.draining && host.lastProbed?.slowRetryStatus === 'probing'
  if (host.timer || windowHidden() || drainProbeInFlight) {
    return
  }
  host.dueAt ??=
    now +
    (host.draining
      ? REMOTE_RUNTIME_SLOW_RETRY_DRAIN_MS
      : withReconnectJitter(SLOW_DELAYS_MS[Math.min(host.attempt, SLOW_DELAYS_MS.length - 1)]))
  const timer = setTimeout(
    () => {
      host.timer = null
      host.dueAt = null
      tick(host)
    },
    Math.max(0, host.dueAt - now)
  )
  timer.unref?.()
  host.timer = timer
}

function giveUp(host: HostSlowRetry): void {
  host.gaveUp = true
  stopTimer(host)
  host.dueAt = null
  for (const member of Array.from(host.latched)) {
    member.slowRetryStandingChanged()
  }
}

/** Called for any successful answer to a probe; a late one still counts. */
export function noteRemoteRuntimePtyHostAnswered(hostId: string): void {
  const host = hosts.get(hostId)
  if (host && !host.gaveUp) {
    host.lastProbeAnswered = true
    if (!host.draining) {
      restart(host)
      host.draining = true
    }
    arm(host)
  }
}

/** A refusal is the host's answer for every pane, so the whole host stops until an outside trigger. */
export function endRemoteRuntimePtyHostSlowRetry(hostId: string): void {
  const host = hosts.get(hostId)
  if (host) {
    giveUp(host)
  }
}

function tick(host: HostSlowRetry): void {
  if (Date.now() - (host.startedAt ?? Date.now()) >= REMOTE_RUNTIME_SLOW_RETRY_GIVE_UP_MS) {
    giveUp(host)
    return
  }
  for (const member of host.latched) {
    // Why re-add: a pane that cannot probe goes to the back, so one stuck pane cannot starve the rest.
    host.latched.delete(member)
    if (member.slowRetryStatus !== 'latched') {
      continue
    }
    host.latched.add(member)
    host.attempt += 1
    host.lastProbed = member
    host.lastProbeAnswered = false
    member.probeAfterDeadline()
    break
  }
  arm(host)
}

function restart(host: HostSlowRetry): void {
  stopTimer(host)
  host.dueAt = null
  host.attempt = 0
  host.startedAt = null
  const revived = host.gaveUp
  host.gaveUp = false
  host.draining = false
  if (revived) {
    // Why: panes that said retries stopped must say they resumed, without waiting to be probed.
    for (const member of Array.from(host.latched)) {
      member.slowRetryStandingChanged()
    }
  }
}

/** Called on every recovery transition of a pane; keeps at most one timer per host. */
export function syncRemoteRuntimePtyHostSlowRetry(
  hostId: string,
  member: HostSlowRetryMember
): void {
  const status = member.slowRetryStatus
  let host = hosts.get(hostId)
  if (!host) {
    if (status !== 'latched') {
      return
    }
    host = {
      outage: new Set(),
      latched: new Set(),
      lastProbed: null,
      draining: false,
      lastProbeAnswered: false,
      timer: null,
      dueAt: null,
      attempt: 0,
      startedAt: null,
      gaveUp: false
    }
    if (hosts.size === 0) {
      watchVisibility(true)
    }
    hosts.set(hostId, host)
  }
  if (host.lastProbed === member && status !== 'probing') {
    host.lastProbed = null
    if (host.draining && status !== 'recovered' && !host.lastProbeAnswered) {
      // Why: only an answer continues a drain; a pane that got none returns the rest to the slow cadence.
      host.draining = false
      host.attempt = 0
      stopTimer(host)
      host.dueAt = null
    }
  }
  if (status === 'latched') {
    host.outage.add(member)
    host.latched.add(member)
  } else {
    host.latched.delete(member)
  }
  if (status === 'recovered' || status === 'gone') {
    if (host.outage.delete(member) && status === 'recovered') {
      // Why only an attach: snapshots and republishes prove nothing, so they never reset the cadence.
      // Why a drain, not a burst: N panes attaching at once would crowd the host's call queue.
      restart(host)
      host.draining = true
    }
  }
  if (host.outage.size === 0) {
    stopTimer(host)
    if (hosts.get(hostId) === host) {
      hosts.delete(hostId)
      if (hosts.size === 0) {
        watchVisibility(false)
      }
    }
    return
  }
  arm(host)
}

/** Wake evidence and Reconnect restart the cadence and the give-up budget. */
export function restartRemoteRuntimePtyHostSlowRetry(hostId: string | undefined): void {
  const host = hostId === undefined ? undefined : hosts.get(hostId)
  if (host) {
    restart(host)
    arm(host)
  }
}

/** The latch still has the host's slow retry behind it, so the pane is not waiting on the user. */
export function hostSlowRetryStands(
  hostId: string | undefined,
  status: HostSlowRetryStatus
): boolean {
  const host = hostId === undefined ? undefined : hosts.get(hostId)
  return (status === 'latched' || status === 'probing') && host !== undefined && !host.gaveUp
}
