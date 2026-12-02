import type { Session } from 'electron'
import { PROXY_PROBE_URL } from '../../../network/proxy-policy-resolution'
import { isProxySessionDirect } from '../../../network/proxy-settings'
import { localSshBrowserPartitionForSession } from '../../routing/local-host-partitions/local-ssh-browser-partitions'
import { browserRouteSessionRegistry } from '../../routing/sessions/browser-route-session-runtime'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import {
  clearBaselineRecoveryCallback,
  getSessionProbeScheduler,
  MAX_CONCURRENT_PROXY_PROBES,
  releaseActiveWaiter,
  setBaselineRecoveryCallback,
  tryAdmitImmediateProbe,
  type ActiveNativeProbe,
  type QueuedProbeRequest
} from './local-browser-webrtc-probe-scheduler'

export { clearBaselineRecoveryCallback, setBaselineRecoveryCallback }

const TIMEOUT_SENTINEL = Symbol('resolve-proxy-timeout')

export const RESOLVE_PROXY_TIMEOUT_MS = 5_000
export const RESOLVE_PROXY_PASS_TIMEOUT_MS = 10_000

export type ProxyProbeOutcome =
  | 'stale'
  | 'baseline-proxied'
  | 'baseline-timeout'
  | Map<string, boolean>

type UrlResolveStatus = 'direct' | 'proxied' | 'timeout'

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
): Promise<UrlResolveStatus> {
  if (timeoutMs <= 0 || isCancelled()) {
    return 'timeout'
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
    return 'timeout'
  }
  let activeProbe: ActiveNativeProbe | null = admitted
  let queued: QueuedProbeRequest | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeoutPromise = new Promise<typeof TIMEOUT_SENTINEL>((resolve) => {
      timer = setTimeout(() => resolve(TIMEOUT_SENTINEL), timeoutMs)
      timer.unref?.()
    })
    let pendingResult: Promise<string | null>
    if (activeProbe) {
      pendingResult = activeProbe.promise
    } else {
      let resolveAdmission!: (promise: Promise<string> | null) => void
      pendingResult = new Promise<string | null>((resolve) => {
        resolveAdmission = resolve
      })
      void pendingResult.catch(() => {})
      queued = {
        url,
        coalesceKey,
        deadlineAt,
        isCancelled,
        settled: false,
        resolve: (probe) => {
          activeProbe = probe
          resolveAdmission(probe ? probe.promise : null)
        }
      }
      scheduler.queue.push(queued)
    }
    const result = await Promise.race([pendingResult, timeoutPromise])
    return result === TIMEOUT_SENTINEL || result === null
      ? 'timeout'
      : result === 'DIRECT'
        ? 'direct'
        : 'proxied'
  } catch {
    return 'proxied'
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
    if (activeProbe) {
      releaseActiveWaiter(sess, scheduler, activeProbe)
    }
  }
}

export async function probeBaselineAndUrls(
  sess: Session,
  urls: Iterable<string>,
  sessionGeneration: number,
  isSessionStale: () => boolean,
  isUrlsStale: () => boolean = isSessionStale
): Promise<ProxyProbeOutcome> {
  const deadlineAt = performance.now() + RESOLVE_PROXY_PASS_TIMEOUT_MS
  const baselineStatus = await resolveUrlDirect(
    sess,
    PROXY_PROBE_URL,
    RESOLVE_PROXY_TIMEOUT_MS,
    isSessionStale,
    sessionGeneration
  )
  if (isSessionStale()) {
    return 'stale'
  }
  if (baselineStatus === 'proxied') {
    return 'baseline-proxied'
  }
  if (baselineStatus === 'timeout') {
    return 'baseline-timeout'
  }
  if (isUrlsStale()) {
    return 'stale'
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
      results.set(
        url,
        (await resolveUrlDirect(sess, url, callTimeoutMs, isUrlsStale, sessionGeneration)) ===
          'direct'
      )
    }
  }
  if (workerCount > 0) {
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()))
  }
  return isUrlsStale() ? 'stale' : results
}
