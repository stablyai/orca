import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  getErrorCode,
  gitExecOptions,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'

// Bound default fan-out across simultaneous creates; older Git ignores the key (2.32+).
const PARALLEL_CHECKOUT_GIT_ARGS = ['-c', 'checkout.workers=4'] as const
const CHECKOUT_WORKERS_CACHE_TTL_MS = 10_000
const CHECKOUT_WORKERS_CACHE_MAX = 128

type CheckoutWorkersCacheEntry = {
  useDefault: boolean
  expiresAt: number
}

const checkoutWorkersCache = new Map<string, CheckoutWorkersCacheEntry>()
const inFlightProbes = new Map<string, Promise<boolean | undefined>>()

function cacheKey(cwd: string, wslDistro?: string): string {
  return `${wslDistro ?? ''}\0${cwd}`
}

function readCached(key: string): boolean | undefined {
  const entry = checkoutWorkersCache.get(key)
  if (!entry) {
    return undefined
  }
  if (entry.expiresAt <= Date.now()) {
    checkoutWorkersCache.delete(key)
    return undefined
  }
  checkoutWorkersCache.delete(key)
  checkoutWorkersCache.set(key, entry)
  return entry.useDefault
}

function writeCached(key: string, useDefault: boolean): void {
  checkoutWorkersCache.delete(key)
  checkoutWorkersCache.set(key, {
    useDefault,
    expiresAt: Date.now() + CHECKOUT_WORKERS_CACHE_TTL_MS
  })
  while (checkoutWorkersCache.size > CHECKOUT_WORKERS_CACHE_MAX) {
    const oldest = checkoutWorkersCache.keys().next()
    if (oldest.done) {
      break
    }
    checkoutWorkersCache.delete(oldest.value)
  }
}

/** Parallel checkout args unless checkout.workers is configured at any scope for this repo and host. */
export async function checkoutWorkersGitArgs(
  cwd: string,
  options: GitWorktreeExecOptions = {}
): Promise<string[]> {
  const key = cacheKey(cwd, options.wslDistro)
  const cached = readCached(key)
  if (cached !== undefined) {
    return cached ? [...PARALLEL_CHECKOUT_GIT_ARGS] : []
  }
  let probe = inFlightProbes.get(key)
  if (!probe) {
    // Shared probes must not inherit one caller's abort signal.
    const probeOptions = { ...options, signal: undefined }
    probe = (async (): Promise<boolean | undefined> => {
      try {
        await gitExecFileAsync(
          ['config', '--get', 'checkout.workers'],
          gitExecOptions(cwd, probeOptions)
        )
        writeCached(key, false)
        return false
      } catch (error) {
        // Exit 1 means unset; other failures keep Git's own default rather than block the checkout.
        if (getErrorCode(error) === '1') {
          writeCached(key, true)
          return true
        }
        return undefined
      }
    })().finally(() => {
      if (inFlightProbes.get(key) === probe) {
        inFlightProbes.delete(key)
      }
    })
    inFlightProbes.set(key, probe)
  }
  return (await probe) ? [...PARALLEL_CHECKOUT_GIT_ARGS] : []
}
