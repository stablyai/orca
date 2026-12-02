import type { Session } from 'electron'
import { PROXY_PROBE_URL } from '../../../network/proxy-policy-resolution'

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

async function resolveUrlDirect(
  sess: Session,
  url: string,
  timeoutMs: number
): Promise<UrlResolveStatus> {
  if (timeoutMs <= 0) {
    return 'timeout'
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const proxyPromise = sess.resolveProxy(url)
    // Suppress late unhandled rejections if the timeout wins the race.
    void proxyPromise.catch(() => {})
    const timeoutPromise = new Promise<typeof TIMEOUT_SENTINEL>((resolve) => {
      timer = setTimeout(() => resolve(TIMEOUT_SENTINEL), timeoutMs)
      timer.unref?.()
    })
    const result = await Promise.race([proxyPromise, timeoutPromise])
    if (result === TIMEOUT_SENTINEL) {
      return 'timeout'
    }
    return result === 'DIRECT' ? 'direct' : 'proxied'
  } catch {
    return 'proxied'
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

export async function probeBaselineAndUrls(
  sess: Session,
  urls: Iterable<string>,
  isStale: () => boolean
): Promise<ProxyProbeOutcome> {
  const deadlineAt = performance.now() + RESOLVE_PROXY_PASS_TIMEOUT_MS
  const baselineStatus = await resolveUrlDirect(sess, PROXY_PROBE_URL, RESOLVE_PROXY_TIMEOUT_MS)
  if (isStale()) {
    return 'stale'
  }
  if (baselineStatus === 'proxied') {
    return 'baseline-proxied'
  }
  if (baselineStatus === 'timeout') {
    return 'baseline-timeout'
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
    while (!isStale()) {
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
      results.set(url, (await resolveUrlDirect(sess, url, callTimeoutMs)) === 'direct')
    }
  }
  if (workerCount > 0) {
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()))
  }
  return isStale() ? 'stale' : results
}
