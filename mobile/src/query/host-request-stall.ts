import { useCallback, useSyncExternalStore } from 'react'
import { hostStatusProbe } from '../transport/connection/host-status-probe-operations'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { UnvalidatedRpcRequestPort } from '../transport/rpc/unvalidated-rpc-request-port'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

const PROBE_MS = 5_000
const TIMEOUT_MS = 3_000
const RETRY_MS = 2_000
const STRIKES = 2

type StallClient = Partial<
  UnvalidatedRpcRequestPort &
    Pick<RpcClient, 'getState' | 'getLastInboundAt' | 'onInbound' | 'onStateChange'>
>
type Tracker = {
  active: Set<{ startedAt: number }>
  listeners: Set<() => void>
  stalled: boolean
  failures: number
  lastResponseAt: number
  probing: boolean
  probeSeq: number
  timer: ReturnType<typeof setTimeout> | null
  stopInbound?: () => void
  stopState?: () => void
}

const trackers = new WeakMap<object, Tracker>()
const trackedPromises = new WeakSet<Promise<unknown>>()
const viewBases = new WeakMap<object, StallClient>()

/** Links a read view to its base client without creating a circular module import. */
export function registerHostReadView(view: object, base: StallClient): void {
  viewBases.set(view, base)
}

const baseOf = (client: StallClient): StallClient => viewBases.get(client) ?? client
const alive = (c: StallClient, t: Tracker) =>
  t.active.size > 0 && (!c.getState || c.getState() === 'connected')
const heardAt = (c: StallClient, t: Tracker) =>
  Math.max(t.lastResponseAt, c.getLastInboundAt?.() ?? -Infinity)
const quietSince = (c: StallClient, t: Tracker) =>
  Math.max(Math.min(...Array.from(t.active, (e) => e.startedAt)), heardAt(c, t))

function emit(t: Tracker, next: boolean): void {
  if (t.stalled !== next) {
    t.stalled = next
    t.listeners.forEach((l) => l())
  }
}

function reset(t: Tracker, clearState = false): void {
  if (t.timer !== null) {
    clearTimeout(t.timer)
    t.timer = null
  }
  t.stopInbound?.()
  t.stopInbound = undefined
  if (clearState) {
    t.stopState?.()
    t.stopState = undefined
  }
  t.probing = false
  t.probeSeq += 1
  t.failures = 0
  emit(t, false)
}

function noteAlive(client: StallClient, t: Tracker): void {
  t.lastResponseAt = Date.now()
  t.failures = 0
  if (t.stalled) {
    reset(t)
  }
  if (!t.probing && t.timer === null && alive(client, t)) {
    arm(client, t, t.lastResponseAt)
  }
}

function arm(client: StallClient, t: Tracker, now: number, minDelayMs = 0): void {
  if (t.timer !== null) {
    clearTimeout(t.timer)
    t.timer = null
  }
  if (!alive(client, t)) {
    return reset(t, t.active.size === 0)
  }
  t.timer = setTimeout(
    () => {
      t.timer = null
      const tick = Date.now()
      if (!alive(client, t)) {
        return reset(t, t.active.size === 0)
      }
      if (tick - quietSince(client, t) < PROBE_MS) {
        return arm(client, t, tick)
      }
      // Probe via status.get so page-world bridge clients (snapshot-only getLastInboundAt) verify live reachability.
      if (t.probing || typeof client.sendRequest !== 'function') {
        return
      }
      t.probing = true
      const seq = ++t.probeSeq
      const port: UnvalidatedRpcRequestPort = { sendRequest: client.sendRequest.bind(client) }
      const opts = { timeoutMs: TIMEOUT_MS, failWhenDisconnected: true }
      void hostStatusProbe.request(port, { probe: true }, opts).then(
        () => {
          if (t.probeSeq !== seq) {
            return
          }
          t.probing = false
          return alive(client, t) ? noteAlive(client, t) : reset(t, t.active.size === 0)
        },
        () => {
          if (t.probeSeq !== seq) {
            return
          }
          t.probing = false
          if (!alive(client, t)) {
            return reset(t, t.active.size === 0)
          }
          if (heardAt(client, t) > tick) {
            return noteAlive(client, t)
          }
          t.failures += 1
          if (t.failures >= STRIKES) {
            emit(t, true)
            t.stopInbound ??= client.onInbound?.(() => noteAlive(client, t))
            arm(client, t, Date.now(), PROBE_MS)
          } else {
            arm(client, t, Date.now(), RETRY_MS)
          }
        }
      )
    },
    Math.max(minDelayMs, quietSince(client, t) + PROBE_MS - now)
  )
}

function trackerFor(client: StallClient) {
  const base = baseOf(client)
  let t = trackers.get(base)
  if (!t) {
    t = {
      active: new Set(),
      listeners: new Set(),
      stalled: false,
      failures: 0,
      lastResponseAt: 0,
      probing: false,
      probeSeq: 0,
      timer: null
    }
    trackers.set(base, t)
  }
  return { base, t }
}

/** How many reads this computer still has to answer. */
export const openHostRequests = (client: StallClient): number =>
  trackers.get(baseOf(client))?.active.size ?? 0

/** Tracks an in-flight read promise while returning the original promise to preserve delivery marks. */
export function trackHostRequest<T>(client: StallClient, promise: Promise<T>): Promise<T> {
  if (trackedPromises.has(promise)) {
    return promise
  }
  trackedPromises.add(promise)
  const { base, t } = trackerFor(client)
  const entry = { startedAt: Date.now() }
  t.active.add(entry)
  t.stopState ??= base.onStateChange?.((state) => {
    if (state === 'connected' && t.active.size > 0 && t.timer === null && !t.probing) {
      arm(base, t, Date.now())
    } else if (state !== 'connected') {
      reset(t)
    }
  })
  if (t.timer === null && !t.stalled && !t.probing) {
    arm(base, t, entry.startedAt)
  }
  const done = (ok: boolean) => {
    if (!t.active.delete(entry)) {
      return
    }
    if (ok) {
      t.lastResponseAt = Date.now()
    }
    if (t.active.size === 0) {
      reset(t, true)
    } else if (ok && (t.stalled || t.failures > 0)) {
      noteAlive(base, t)
    } else if (!t.stalled && !t.probing) {
      arm(base, t, Date.now())
    }
  }
  void promise.then(
    () => done(true),
    () => done(false)
  )
  return promise
}

const alwaysFalse = () => false

export function useHostRequestStalled(
  client: RpcClient | null,
  connState: ConnectionState
): boolean {
  const t = client && connState === 'connected' ? trackerFor(client).t : null
  const sub = useCallback(
    (l: () => void) =>
      t ? (t.listeners.add(l), () => t.listeners.delete(l)) : subscribeToNothing(),
    [t]
  )
  return useSyncExternalStore(sub, () => t?.stalled ?? false, alwaysFalse)
}
