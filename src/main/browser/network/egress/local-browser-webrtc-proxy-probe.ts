import type { Session } from 'electron'
import { PROXY_PROBE_URL } from '../../../network/proxy-policy-resolution'
import { isProxySessionDirect } from '../../../network/proxy-settings'
import { localSshBrowserPartitionForSession } from '../../routing/local-host-partitions/local-ssh-browser-partitions'
import { browserRouteSessionRegistry } from '../../routing/sessions/browser-route-session-runtime'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'

const MAX_CONCURRENT_PROXY_PROBES = 8
const TIMEOUT_SENTINEL = Symbol('resolve-proxy-timeout')

export const RESOLVE_PROXY_TIMEOUT_MS = 5_000
export const RESOLVE_PROXY_PASS_TIMEOUT_MS = 10_000

export type ProxyProbeOutcome =
  | 'stale'
  | 'baseline-proxied'
  | 'baseline-timeout'
  | Map<string, boolean>

type UrlResolveStatus = 'direct' | 'proxied' | 'timeout'

type QueuedProbeRequest = {
  url: string
  coalesceKey: string
  deadlineAt: number
  isCancelled: () => boolean
  settled: boolean
  resolve: (promise: Promise<string> | null) => void
}

type SessionProbeScheduler = {
  inFlightUrls: number
  inFlightByKey: Map<string, Promise<string>>
  queue: QueuedProbeRequest[]
}

const sessionProbeSchedulers = new WeakMap<Session, SessionProbeScheduler>()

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

function getSessionProbeScheduler(sess: Session): SessionProbeScheduler {
  let scheduler = sessionProbeSchedulers.get(sess)
  if (!scheduler) {
    scheduler = { inFlightUrls: 0, inFlightByKey: new Map(), queue: [] }
    sessionProbeSchedulers.set(sess, scheduler)
  }
  return scheduler
}

function dispatchNativeResolveProxy(
  sess: Session,
  scheduler: SessionProbeScheduler,
  url: string,
  coalesceKey: string,
  isBaseline: boolean
): Promise<string> {
  const existing = scheduler.inFlightByKey.get(coalesceKey)
  if (existing) {
    return existing
  }
  if (!isBaseline) {
    scheduler.inFlightUrls += 1
  }
  let rawPromise: Promise<string>
  try {
    rawPromise = sess.resolveProxy(url)
  } catch (error) {
    if (!isBaseline) {
      scheduler.inFlightUrls -= 1
      pumpSessionProbeQueue(sess, scheduler)
    }
    const rejected = Promise.reject(error)
    void rejected.catch(() => {})
    return rejected
  }
  // Suppress late unhandled rejections if a caller times out before settlement.
  void rawPromise.catch(() => {})
  const trackedPromise = rawPromise.finally(() => {
    if (scheduler.inFlightByKey.get(coalesceKey) === trackedPromise) {
      scheduler.inFlightByKey.delete(coalesceKey)
    }
    if (!isBaseline) {
      scheduler.inFlightUrls -= 1
      pumpSessionProbeQueue(sess, scheduler)
    }
  })
  void trackedPromise.catch(() => {})
  scheduler.inFlightByKey.set(coalesceKey, trackedPromise)
  return trackedPromise
}

function pumpSessionProbeQueue(sess: Session, scheduler: SessionProbeScheduler): void {
  while (scheduler.queue.length > 0) {
    const next = scheduler.queue[0]
    if (next.settled || next.isCancelled() || performance.now() >= next.deadlineAt) {
      scheduler.queue.shift()
      if (!next.settled) {
        next.settled = true
        next.resolve(null)
      }
      continue
    }
    const existing = scheduler.inFlightByKey.get(next.coalesceKey)
    if (existing) {
      scheduler.queue.shift()
      next.settled = true
      next.resolve(existing)
      continue
    }
    if (scheduler.inFlightUrls >= MAX_CONCURRENT_PROXY_PROBES) {
      return
    }
    scheduler.queue.shift()
    next.settled = true
    next.resolve(dispatchNativeResolveProxy(sess, scheduler, next.url, next.coalesceKey, false))
  }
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
  const isBaseline = url === PROXY_PROBE_URL
  const coalesceKey = `${sessionGeneration}:${url}`
  let proxyPromise: Promise<string> | null = scheduler.inFlightByKey.get(coalesceKey) ?? null
  if (
    !proxyPromise &&
    (isBaseline ||
      (scheduler.inFlightUrls < MAX_CONCURRENT_PROXY_PROBES && scheduler.queue.length === 0))
  ) {
    proxyPromise = dispatchNativeResolveProxy(sess, scheduler, url, coalesceKey, isBaseline)
  }

  let queued: QueuedProbeRequest | null = null
  let activePromise: Promise<string> | null = proxyPromise
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeoutPromise = new Promise<typeof TIMEOUT_SENTINEL>((resolve) => {
      timer = setTimeout(() => resolve(TIMEOUT_SENTINEL), timeoutMs)
      timer.unref?.()
    })

    let pendingResult: Promise<string | null>
    if (proxyPromise) {
      pendingResult = proxyPromise
    } else {
      let resolveAdmission!: (promise: Promise<string> | null) => void
      pendingResult = new Promise<string | null>((resolve) => {
        resolveAdmission = resolve
      })
      queued = {
        url,
        coalesceKey,
        deadlineAt,
        isCancelled,
        settled: false,
        resolve: (admitted) => {
          activePromise = admitted
          resolveAdmission(admitted)
        }
      }
      scheduler.queue.push(queued)
    }

    const result = await Promise.race([pendingResult, timeoutPromise])
    if (result === TIMEOUT_SENTINEL || result === null) {
      if (activePromise && scheduler.inFlightByKey.get(coalesceKey) === activePromise) {
        scheduler.inFlightByKey.delete(coalesceKey)
      }
      return 'timeout'
    }
    return result === 'DIRECT' ? 'direct' : 'proxied'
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
