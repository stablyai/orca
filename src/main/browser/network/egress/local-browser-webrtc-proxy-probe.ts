import type { Session } from 'electron'
import { PROXY_PROBE_URL } from '../../../network/proxy-policy-resolution'
import { isProxySessionDirect } from '../../../network/proxy-settings'
import { localSshBrowserPartitionForSession } from '../../routing/local-host-partitions/local-ssh-browser-partitions'
import { browserRouteSessionRegistry } from '../../routing/sessions/browser-route-session-runtime'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import {
  attachProbeWaiter,
  clearBaselineRecoveryCallback,
  getSessionProbeScheduler,
  MAX_CONCURRENT_PROXY_PROBES,
  releaseProbeWaiter,
  setBaselineRecoveryCallback,
  tryAdmitImmediateProbe,
  type ActiveNativeProbe,
  type ProbeWaiter,
  type QueuedProbeRequest
} from './local-browser-webrtc-probe-scheduler'

export { clearBaselineRecoveryCallback, setBaselineRecoveryCallback, type ActiveNativeProbe }

const TIMEOUT_SENTINEL = Symbol('resolve-proxy-timeout')

export const RESOLVE_PROXY_TIMEOUT_MS = 5_000
export const RESOLVE_PROXY_PASS_TIMEOUT_MS = 10_000

export type ProxyProbeOutcome =
  | { kind: 'stale' }
  | { kind: 'baseline-direct-stale' }
  | { kind: 'baseline-proxied' }
  | { kind: 'baseline-timeout'; probe: ActiveNativeProbe | null }
  | { kind: 'verified'; results: Map<string, boolean> }

type UrlResolveStatus = 'direct' | 'proxied' | 'timeout'

type UrlResolveResult = {
  status: UrlResolveStatus
  probe: ActiveNativeProbe | null
}

export function isLocalBrowserProfileSession(candidate: Session): boolean {
  return (
    browserRouteSessionRegistry.getPartitionForSession(candidate) === null &&
    localSshBrowserPartitionForSession(candidate) === null &&
    browserSessionRegistry.profileIdForSession(candidate) !== null
  )
}

export function isDirectLocalProfileSession(sess: Session): boolean {
  return isLocalBrowserProfileSession(sess) && isProxySessionDirect(sess)
}

async function resolveUrlDirect(
  sess: Session,
  url: string,
  timeoutMs: number,
  isCancelled: () => boolean,
  sessionGeneration: number
): Promise<UrlResolveResult> {
  if (timeoutMs <= 0 || isCancelled()) {
    return { status: 'timeout', probe: null }
  }
  const deadlineAt = performance.now() + timeoutMs
  const scheduler = getSessionProbeScheduler(sess)
  const coalesceKey = `${sessionGeneration}:${url}`
  const admitted = tryAdmitImmediateProbe(
    sess,
    scheduler,
    url,
    coalesceKey,
    url === PROXY_PROBE_URL
  )
  if (admitted === 'reject') {
    return { status: 'timeout', probe: null }
  }
  let activeProbe: ActiveNativeProbe | null = admitted
  let queued: QueuedProbeRequest | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let waiter: ProbeWaiter | null = null
  let timedOut = false
  try {
    let finish!: (value: string | typeof TIMEOUT_SENTINEL | null) => void
    let fail!: (error: unknown) => void
    let done = false
    const resultPromise = new Promise<string | typeof TIMEOUT_SENTINEL | null>(
      (resolve, reject) => {
        finish = (value) => {
          if (done) {
            return
          }
          done = true
          resolve(value)
        }
        fail = (error) => {
          if (done) {
            return
          }
          done = true
          reject(error)
        }
      }
    )
    waiter = { onResolve: finish, onReject: fail }
    const attach = (probe: ActiveNativeProbe): void => {
      activeProbe = probe
      attachProbeWaiter(probe, waiter!)
    }
    if (activeProbe) {
      attach(activeProbe)
    } else {
      queued = {
        url,
        coalesceKey,
        deadlineAt,
        isCancelled,
        settled: false,
        resolve: (probe) => {
          if (!probe) {
            finish(null)
            return
          }
          attach(probe)
        }
      }
      scheduler.queue.push(queued)
    }
    if (!done) {
      timer = setTimeout(() => {
        if (done) {
          return
        }
        timedOut = true
        finish(TIMEOUT_SENTINEL)
      }, timeoutMs)
      timer.unref?.()
    }
    const result = await resultPromise
    return {
      status:
        result === TIMEOUT_SENTINEL || result === null
          ? 'timeout'
          : result === 'DIRECT'
            ? 'direct'
            : 'proxied',
      probe: activeProbe
    }
  } catch {
    return { status: 'proxied', probe: activeProbe }
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
    if (queued && !queued.settled) {
      queued.settled = true
      const idx = scheduler.queue.indexOf(queued)
      if (idx !== -1) {
        scheduler.queue.splice(idx, 1)
      }
    }
    if (activeProbe && waiter) {
      releaseProbeWaiter(sess, scheduler, activeProbe, waiter, timedOut)
    }
  }
}

export async function probeBaselineAndUrls(
  sess: Session,
  urls: Iterable<string>,
  sessionGeneration: number,
  isSessionStale: () => boolean,
  isUrlsStale: () => boolean = isSessionStale,
  adoptBaselineDirectGeneration?: (probe: ActiveNativeProbe) => number | null
): Promise<ProxyProbeOutcome> {
  const deadlineAt = performance.now() + RESOLVE_PROXY_PASS_TIMEOUT_MS
  const baseline = await resolveUrlDirect(
    sess,
    PROXY_PROBE_URL,
    RESOLVE_PROXY_TIMEOUT_MS,
    isSessionStale,
    sessionGeneration
  )
  let effectiveGeneration = sessionGeneration
  if (baseline.status === 'direct' && isSessionStale()) {
    const adopted =
      baseline.probe && adoptBaselineDirectGeneration
        ? adoptBaselineDirectGeneration(baseline.probe)
        : null
    if (adopted === null) {
      return { kind: 'stale' }
    }
    effectiveGeneration = adopted
  } else if (isSessionStale()) {
    return { kind: 'stale' }
  }
  if (baseline.status === 'proxied') {
    return { kind: 'baseline-proxied' }
  }
  if (baseline.status === 'timeout') {
    return { kind: 'baseline-timeout', probe: baseline.probe }
  }
  if (isUrlsStale()) {
    return { kind: 'baseline-direct-stale' }
  }
  const results = new Map<string, boolean>([[PROXY_PROBE_URL, true]])
  const urlsToProbe: string[] = []
  for (const url of urls) {
    if (!results.has(url)) {
      results.set(url, false)
      urlsToProbe.push(url)
    }
  }
  let nextIndex = 0
  const workerCount = Math.min(MAX_CONCURRENT_PROXY_PROBES, urlsToProbe.length)
  const runWorker = async (): Promise<void> => {
    while (!isUrlsStale()) {
      const remainingMs = deadlineAt - performance.now()
      if (remainingMs <= 0) {
        return
      }
      const index = nextIndex++
      if (index >= urlsToProbe.length) {
        return
      }
      const url = urlsToProbe[index]
      const callTimeoutMs = Math.min(RESOLVE_PROXY_TIMEOUT_MS, remainingMs)
      const urlResult = await resolveUrlDirect(
        sess,
        url,
        callTimeoutMs,
        isUrlsStale,
        effectiveGeneration
      )
      results.set(url, urlResult.status === 'direct')
    }
  }
  if (workerCount > 0) {
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()))
  }
  if (isSessionStale()) {
    return { kind: 'stale' }
  }
  return isUrlsStale() ? { kind: 'baseline-direct-stale' } : { kind: 'verified', results }
}
