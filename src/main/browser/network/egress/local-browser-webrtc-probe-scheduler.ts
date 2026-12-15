import type { Session } from 'electron'
import {
  attachProbeWaiter,
  clearBaselineRecoveryCallback,
  clearPendingRecovery,
  createNativeProbe,
  getSessionProbeScheduler,
  notifyProbeWaiter,
  setBaselineRecoveryCallback,
  type ActiveNativeProbe,
  type ProbeOutcome,
  type ProbeWaiter,
  type QueuedProbeRequest,
  type SessionProbeScheduler
} from './local-browser-webrtc-probe-waiters'

export {
  attachProbeWaiter,
  clearBaselineRecoveryCallback,
  getSessionProbeScheduler,
  setBaselineRecoveryCallback,
  type ActiveNativeProbe,
  type ProbeWaiter,
  type QueuedProbeRequest,
  type SessionProbeScheduler
}

export const MAX_CONCURRENT_PROXY_PROBES = 8
const MAX_TOTAL_UNSETTLED_URL_PROBES = 16
const MAX_CONCURRENT_BASELINE_PROBES = 2
const MAX_UNSETTLED_PROBES_PER_URL = 2
export const MAX_QUEUED_PROXY_PROBES = 128

function getJoinableInFlightProbe(
  scheduler: SessionProbeScheduler,
  coalesceKey: string
): ActiveNativeProbe | undefined {
  const existing = scheduler.inFlightByKey.get(coalesceKey)
  if (!existing || existing.settled || existing.timedOut) {
    return undefined
  }
  return existing.isBaseline || existing.holdsActiveSlot ? existing : undefined
}

function canDispatchNonBaselineUrl(scheduler: SessionProbeScheduler, url: string): boolean {
  return (
    scheduler.activeUrlProbes < MAX_CONCURRENT_PROXY_PROBES &&
    scheduler.totalUnsettledUrlProbes < MAX_TOTAL_UNSETTLED_URL_PROBES &&
    (scheduler.unsettledCountByUrl.get(url) ?? 0) < MAX_UNSETTLED_PROBES_PER_URL
  )
}

function evictInFlightProbe(scheduler: SessionProbeScheduler, probe: ActiveNativeProbe): void {
  if (scheduler.inFlightByKey.get(probe.coalesceKey) === probe) {
    scheduler.inFlightByKey.delete(probe.coalesceKey)
  }
}

function finishBaselineProbe(
  scheduler: SessionProbeScheduler,
  probe: ActiveNativeProbe,
  baselineDirect: boolean,
  hadLiveWaiters: boolean
): void {
  scheduler.totalUnsettledBaselineProbes -= 1
  scheduler.lastBaselineOutcome = baselineDirect ? 'direct' : 'proxied'
  const recoveryProbe = scheduler.pendingBaselineRecoveryProbe
  const matchesRecovery = recoveryProbe === null || recoveryProbe === probe
  if (baselineDirect && scheduler.pendingBaselineRecovery !== null && matchesRecovery) {
    if (hadLiveWaiters && recoveryProbe === probe) {
      return
    }
    const recovery = scheduler.pendingBaselineRecovery
    clearPendingRecovery(scheduler)
    queueMicrotask(recovery)
  } else if (
    scheduler.totalUnsettledBaselineProbes === 0 ||
    (!baselineDirect && recoveryProbe === probe)
  ) {
    clearPendingRecovery(scheduler)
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

export function releaseProbeWaiter(
  sess: Session,
  scheduler: SessionProbeScheduler,
  probe: ActiveNativeProbe,
  waiter: ProbeWaiter,
  timedOut: boolean
): void {
  probe.waiters.delete(waiter)
  if (probe.settled) {
    return
  }
  if (timedOut && !probe.timedOut) {
    probe.timedOut = true
    evictInFlightProbe(scheduler, probe)
  }
  if (!probe.isBaseline && probe.waiters.size === 0 && probe.holdsActiveSlot) {
    probe.holdsActiveSlot = false
    evictInFlightProbe(scheduler, probe)
    scheduler.activeUrlProbes -= 1
    pumpSessionProbeQueue(sess, scheduler)
  }
}

function dispatchNativeResolveProxy(
  sess: Session,
  scheduler: SessionProbeScheduler,
  url: string,
  coalesceKey: string,
  isBaseline: boolean
): ActiveNativeProbe {
  const existing = getJoinableInFlightProbe(scheduler, coalesceKey)
  if (existing) {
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
    const failedProbe = createNativeProbe(url, coalesceKey, isBaseline, { ok: false, error })
    if (isBaseline) {
      finishBaselineProbe(scheduler, failedProbe, false, false)
    } else {
      finishNonBaselineProbe(sess, scheduler, url, true)
    }
    return failedProbe
  }
  const probe = createNativeProbe(url, coalesceKey, isBaseline)
  const finalizeProbe = (outcome: ProbeOutcome): void => {
    probe.settled = true
    probe.settledOutcome = outcome
    evictInFlightProbe(scheduler, probe)
    const liveWaiters = [...probe.waiters]
    probe.waiters.clear()
    for (const waiter of liveWaiters) {
      notifyProbeWaiter(waiter, outcome)
    }
    if (isBaseline) {
      finishBaselineProbe(
        scheduler,
        probe,
        outcome.ok && outcome.value === 'DIRECT',
        liveWaiters.length > 0
      )
      return
    }
    const releaseActiveSlot = probe.holdsActiveSlot
    probe.holdsActiveSlot = false
    finishNonBaselineProbe(sess, scheduler, url, releaseActiveSlot)
  }
  // Attach one settlement listener per native probe so timed-out callers do not retain reactions.
  void rawPromise
    .then(
      (result) => finalizeProbe({ ok: true, value: result }),
      (error) => finalizeProbe({ ok: false, error })
    )
    .catch(() => {})
  scheduler.inFlightByKey.set(coalesceKey, probe)
  return probe
}

function pumpSessionProbeQueue(sess: Session, scheduler: SessionProbeScheduler): void {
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
      const probe =
        getJoinableInFlightProbe(scheduler, next.coalesceKey) ??
        (canDispatchNonBaselineUrl(scheduler, next.url)
          ? dispatchNativeResolveProxy(sess, scheduler, next.url, next.coalesceKey, false)
          : null)
      if (!probe) {
        i += 1
        continue
      }
      scheduler.queue.splice(i, 1)
      next.settled = true
      next.resolve(probe)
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
    return existing
  }
  if (isBaseline) {
    return scheduler.totalUnsettledBaselineProbes >= MAX_CONCURRENT_BASELINE_PROBES
      ? 'reject'
      : dispatchNativeResolveProxy(sess, scheduler, url, coalesceKey, true)
  }
  if (scheduler.queue.length > 0) {
    pumpSessionProbeQueue(sess, scheduler)
  }
  const coalesced = getJoinableInFlightProbe(scheduler, coalesceKey)
  if (coalesced) {
    return coalesced
  }
  if (canDispatchNonBaselineUrl(scheduler, url)) {
    return dispatchNativeResolveProxy(sess, scheduler, url, coalesceKey, false)
  }
  return scheduler.queue.length >= MAX_QUEUED_PROXY_PROBES ? 'reject' : null
}
