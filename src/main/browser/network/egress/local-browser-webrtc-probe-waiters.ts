import type { Session } from 'electron'

export type ProbeOutcome = { ok: true; value: string } | { ok: false; error: unknown }

export type ProbeWaiter = {
  onResolve: (result: string) => void
  onReject: (error: unknown) => void
}

export type ActiveNativeProbe = {
  url: string
  coalesceKey: string
  isBaseline: boolean
  waiters: Set<ProbeWaiter>
  holdsActiveSlot: boolean
  timedOut: boolean
  settled: boolean
  settledOutcome?: ProbeOutcome
}

export type QueuedProbeRequest = {
  url: string
  coalesceKey: string
  deadlineAt: number
  isCancelled: () => boolean
  settled: boolean
  resolve: (probe: ActiveNativeProbe | null) => void
}

export type SessionProbeScheduler = {
  activeUrlProbes: number
  totalUnsettledUrlProbes: number
  totalUnsettledBaselineProbes: number
  unsettledCountByUrl: Map<string, number>
  inFlightByKey: Map<string, ActiveNativeProbe>
  queue: QueuedProbeRequest[]
  pumping: boolean
  pendingBaselineRecovery: (() => void) | null
  pendingBaselineRecoveryProbe: ActiveNativeProbe | null
  lastBaselineOutcome: 'direct' | 'proxied' | null
}

const sessionProbeSchedulers = new WeakMap<Session, SessionProbeScheduler>()

export function clearPendingRecovery(scheduler: SessionProbeScheduler): void {
  scheduler.pendingBaselineRecovery = null
  scheduler.pendingBaselineRecoveryProbe = null
}

export function notifyProbeWaiter(waiter: ProbeWaiter, outcome: ProbeOutcome): void {
  if (outcome.ok) {
    waiter.onResolve(outcome.value)
  } else {
    waiter.onReject(outcome.error)
  }
}

export function createNativeProbe(
  url: string,
  coalesceKey: string,
  isBaseline: boolean,
  settledOutcome?: ProbeOutcome
): ActiveNativeProbe {
  return {
    url,
    coalesceKey,
    isBaseline,
    waiters: new Set(),
    holdsActiveSlot: !isBaseline && settledOutcome === undefined,
    timedOut: false,
    settled: settledOutcome !== undefined,
    settledOutcome
  }
}

export function attachProbeWaiter(probe: ActiveNativeProbe, waiter: ProbeWaiter): void {
  if (probe.settled && probe.settledOutcome) {
    notifyProbeWaiter(waiter, probe.settledOutcome)
    return
  }
  probe.waiters.add(waiter)
}

export function getSessionProbeScheduler(sess: Session): SessionProbeScheduler {
  let scheduler = sessionProbeSchedulers.get(sess)
  if (!scheduler) {
    scheduler = {
      activeUrlProbes: 0,
      totalUnsettledUrlProbes: 0,
      totalUnsettledBaselineProbes: 0,
      unsettledCountByUrl: new Map(),
      inFlightByKey: new Map(),
      queue: [],
      pumping: false,
      pendingBaselineRecovery: null,
      pendingBaselineRecoveryProbe: null,
      lastBaselineOutcome: null
    }
    sessionProbeSchedulers.set(sess, scheduler)
  }
  return scheduler
}

export function setBaselineRecoveryCallback(
  sess: Session,
  callback: () => void,
  probe: ActiveNativeProbe | null = null
): void {
  const scheduler = getSessionProbeScheduler(sess)
  if (scheduler.totalUnsettledBaselineProbes === 0) {
    clearPendingRecovery(scheduler)
    if (scheduler.lastBaselineOutcome === 'direct') {
      queueMicrotask(callback)
    }
    return
  }
  scheduler.pendingBaselineRecovery = callback
  scheduler.pendingBaselineRecoveryProbe = probe
}

export function clearBaselineRecoveryCallback(sess: Session): void {
  const scheduler = sessionProbeSchedulers.get(sess)
  if (scheduler) {
    clearPendingRecovery(scheduler)
  }
}
