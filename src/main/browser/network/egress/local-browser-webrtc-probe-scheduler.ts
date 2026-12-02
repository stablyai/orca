import type { Session } from 'electron'

export const MAX_CONCURRENT_PROXY_PROBES = 8
const MAX_TOTAL_UNSETTLED_URL_PROBES = 16
const MAX_CONCURRENT_BASELINE_PROBES = 2
const MAX_UNSETTLED_PROBES_PER_URL = 2
export const MAX_QUEUED_PROXY_PROBES = 128

export type ActiveNativeProbe = {
  url: string
  coalesceKey: string
  isBaseline: boolean
  promise: Promise<string>
  activeWaiters: number
  holdsActiveSlot: boolean
  settled: boolean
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
  lastBaselineOutcome: 'direct' | 'proxied' | null
}

const sessionProbeSchedulers = new WeakMap<Session, SessionProbeScheduler>()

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
      lastBaselineOutcome: null
    }
    sessionProbeSchedulers.set(sess, scheduler)
  }
  return scheduler
}

export function setBaselineRecoveryCallback(sess: Session, callback: () => void): void {
  const scheduler = getSessionProbeScheduler(sess)
  if (scheduler.totalUnsettledBaselineProbes === 0) {
    scheduler.pendingBaselineRecovery = null
    if (scheduler.lastBaselineOutcome === 'direct') {
      queueMicrotask(callback)
    }
    return
  }
  scheduler.pendingBaselineRecovery = callback
}

export function clearBaselineRecoveryCallback(sess: Session): void {
  const scheduler = sessionProbeSchedulers.get(sess)
  if (scheduler) {
    scheduler.pendingBaselineRecovery = null
  }
}

function getJoinableInFlightProbe(
  scheduler: SessionProbeScheduler,
  coalesceKey: string
): ActiveNativeProbe | undefined {
  const existing = scheduler.inFlightByKey.get(coalesceKey)
  return existing && (existing.isBaseline || existing.holdsActiveSlot) ? existing : undefined
}

export function canDispatchNonBaselineUrl(scheduler: SessionProbeScheduler, url: string): boolean {
  return (
    scheduler.activeUrlProbes < MAX_CONCURRENT_PROXY_PROBES &&
    scheduler.totalUnsettledUrlProbes < MAX_TOTAL_UNSETTLED_URL_PROBES &&
    (scheduler.unsettledCountByUrl.get(url) ?? 0) < MAX_UNSETTLED_PROBES_PER_URL
  )
}

function finishBaselineProbe(scheduler: SessionProbeScheduler, baselineDirect: boolean): void {
  scheduler.totalUnsettledBaselineProbes -= 1
  scheduler.lastBaselineOutcome = baselineDirect ? 'direct' : 'proxied'
  if (baselineDirect && scheduler.pendingBaselineRecovery !== null) {
    const recovery = scheduler.pendingBaselineRecovery
    scheduler.pendingBaselineRecovery = null
    queueMicrotask(recovery)
  } else if (scheduler.totalUnsettledBaselineProbes === 0) {
    scheduler.pendingBaselineRecovery = null
  }
}

function finishNonBaselineProbe(
  sess: Session,
  scheduler: SessionProbeScheduler,
  url: string,
  releaseActiveSlot: boolean
): void {
  if (releaseActiveSlot) {
    scheduler.activeUrlProbes -= 1
  }
  scheduler.totalUnsettledUrlProbes -= 1
  const remaining = (scheduler.unsettledCountByUrl.get(url) ?? 0) - 1
  if (remaining <= 0) {
    scheduler.unsettledCountByUrl.delete(url)
  } else {
    scheduler.unsettledCountByUrl.set(url, remaining)
  }
  pumpSessionProbeQueue(sess, scheduler)
}

export function releaseActiveWaiter(
  sess: Session,
  scheduler: SessionProbeScheduler,
  probe: ActiveNativeProbe
): void {
  probe.activeWaiters = Math.max(0, probe.activeWaiters - 1)
  if (!probe.isBaseline && probe.activeWaiters === 0 && probe.holdsActiveSlot && !probe.settled) {
    probe.holdsActiveSlot = false
    if (scheduler.inFlightByKey.get(probe.coalesceKey) === probe) {
      scheduler.inFlightByKey.delete(probe.coalesceKey)
    }
    scheduler.activeUrlProbes -= 1
    pumpSessionProbeQueue(sess, scheduler)
  }
}

export function dispatchNativeResolveProxy(
  sess: Session,
  scheduler: SessionProbeScheduler,
  url: string,
  coalesceKey: string,
  isBaseline: boolean
): ActiveNativeProbe {
  const existing = getJoinableInFlightProbe(scheduler, coalesceKey)
  if (existing) {
    existing.activeWaiters += 1
    return existing
  }
  if (isBaseline) {
    scheduler.totalUnsettledBaselineProbes += 1
    scheduler.lastBaselineOutcome = null
  } else {
    scheduler.activeUrlProbes += 1
    scheduler.totalUnsettledUrlProbes += 1
    scheduler.unsettledCountByUrl.set(url, (scheduler.unsettledCountByUrl.get(url) ?? 0) + 1)
  }
  let rawPromise: Promise<string>
  try {
    rawPromise = sess.resolveProxy(url)
  } catch (error) {
    if (isBaseline) {
      finishBaselineProbe(scheduler, false)
    } else {
      finishNonBaselineProbe(sess, scheduler, url, true)
    }
    const rejected = Promise.reject(error)
    void rejected.catch(() => {})
    return {
      url,
      coalesceKey,
      isBaseline,
      promise: rejected,
      activeWaiters: 1,
      holdsActiveSlot: false,
      settled: true
    }
  }
  // Suppress late unhandled rejections if a caller times out before settlement.
  void rawPromise.catch(() => {})
  const probe: ActiveNativeProbe = {
    url,
    coalesceKey,
    isBaseline,
    promise: rawPromise,
    activeWaiters: 1,
    holdsActiveSlot: !isBaseline,
    settled: false
  }
  const finalizeProbe = (baselineDirect: boolean): void => {
    probe.settled = true
    if (scheduler.inFlightByKey.get(coalesceKey) === probe) {
      scheduler.inFlightByKey.delete(coalesceKey)
    }
    if (isBaseline) {
      finishBaselineProbe(scheduler, baselineDirect)
      return
    }
    const releaseActiveSlot = probe.holdsActiveSlot
    probe.holdsActiveSlot = false
    finishNonBaselineProbe(sess, scheduler, url, releaseActiveSlot)
  }
  const trackedPromise = rawPromise.then(
    (result) => {
      finalizeProbe(isBaseline && result === 'DIRECT')
      return result
    },
    (error) => {
      finalizeProbe(false)
      throw error
    }
  )
  void trackedPromise.catch(() => {})
  probe.promise = trackedPromise
  scheduler.inFlightByKey.set(coalesceKey, probe)
  return probe
}

export function pumpSessionProbeQueue(sess: Session, scheduler: SessionProbeScheduler): void {
  if (scheduler.pumping) {
    return
  }
  scheduler.pumping = true
  try {
    let i = 0
    while (i < scheduler.queue.length) {
      const next = scheduler.queue[i]
      if (next.settled || next.isCancelled() || performance.now() >= next.deadlineAt) {
        scheduler.queue.splice(i, 1)
        if (!next.settled) {
          next.settled = true
          next.resolve(null)
        }
        continue
      }
      const existing = getJoinableInFlightProbe(scheduler, next.coalesceKey)
      if (existing) {
        scheduler.queue.splice(i, 1)
        next.settled = true
        existing.activeWaiters += 1
        next.resolve(existing)
        continue
      }
      if (!canDispatchNonBaselineUrl(scheduler, next.url)) {
        i += 1
        continue
      }
      scheduler.queue.splice(i, 1)
      next.settled = true
      next.resolve(dispatchNativeResolveProxy(sess, scheduler, next.url, next.coalesceKey, false))
    }
  } finally {
    scheduler.pumping = false
  }
}

export function tryAdmitImmediateProbe(
  sess: Session,
  scheduler: SessionProbeScheduler,
  url: string,
  coalesceKey: string,
  isBaseline: boolean
): ActiveNativeProbe | 'reject' | null {
  const existing = getJoinableInFlightProbe(scheduler, coalesceKey)
  if (existing) {
    existing.activeWaiters += 1
    return existing
  }
  if (isBaseline) {
    if (scheduler.totalUnsettledBaselineProbes >= MAX_CONCURRENT_BASELINE_PROBES) {
      return 'reject'
    }
    return dispatchNativeResolveProxy(sess, scheduler, url, coalesceKey, true)
  }
  if (scheduler.queue.length > 0) {
    pumpSessionProbeQueue(sess, scheduler)
  }
  const coalesced = getJoinableInFlightProbe(scheduler, coalesceKey)
  if (coalesced) {
    coalesced.activeWaiters += 1
    return coalesced
  }
  if (canDispatchNonBaselineUrl(scheduler, url)) {
    return dispatchNativeResolveProxy(sess, scheduler, url, coalesceKey, false)
  }
  return scheduler.queue.length >= MAX_QUEUED_PROXY_PROBES ? 'reject' : null
}
