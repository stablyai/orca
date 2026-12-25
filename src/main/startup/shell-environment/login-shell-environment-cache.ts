import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import {
  resolveProfileLoadingFallbackShell,
  resolveProfileLoadingShell
} from './hydrate-shell-path'

export type LoginShellEnvironmentCapture = {
  status: 'captured' | 'fallback'
  env: NodeJS.ProcessEnv
  /** On a cached read that came before any result: the first capture, still running. */
  firstRun?: Promise<LoginShellEnvironmentCapture>
}

type CachedEnvironment = {
  /** The last good result: a process-env fallback stays only until a capture replaces it. */
  last?: LoginShellEnvironmentCapture
  /** 0 process env, 1 fallback-shell capture, 2 primary-shell capture; a lower rank never replaces a higher one. */
  lastRank: 0 | 1 | 2
  /** When the newest finished run started; an older run finishing later is ignored. */
  attemptedAt: number
  timeoutUntil?: number
  running?: { capture: Promise<LoginShellEnvironmentCapture>; startedAt: number }
}

const environmentCache = new Map<string, CachedEnvironment>()
const MAX_CACHED_ENVIRONMENTS = 8
/** Moves whenever a cached capture is replaced or dropped. */
let cacheRevision = 0

/** Lets a reader of the cached capture tell, synchronously, that what it read is still current. */
export function loginShellEnvironmentRevision(): number {
  return cacheRevision
}

function shellCacheKey(shell: string, fallback: string | null, envKey = ''): string {
  return `${shell}\0${fallback ?? ''}\0${envKey}`
}

function defaultShellCacheKey(): string | undefined {
  const shell = resolveProfileLoadingShell()
  return shell ? shellCacheKey(shell, resolveProfileLoadingFallbackShell()) : undefined
}

/** Read the default profile synchronously at spawn, without scheduling another capture. */
export function cachedLoginShellVariable(name: string): string | undefined {
  const key = defaultShellCacheKey()
  const env = key === undefined ? undefined : environmentCache.get(key)?.last?.env
  return env && readEnvironmentVariable(env, name)
}

export function cachedEnvironment(
  shell: string,
  fallback: string | null,
  envKey: string
): CachedEnvironment {
  const key = shellCacheKey(shell, fallback, envKey)
  const existing = environmentCache.get(key)
  if (existing) {
    environmentCache.delete(key)
    environmentCache.set(key, existing)
    return existing
  }
  while (environmentCache.size >= MAX_CACHED_ENVIRONMENTS) {
    // Spawn checks need the default profile even after unrelated shell probes fill the cache.
    const defaultKey = defaultShellCacheKey()
    const oldest = [...environmentCache.keys()].find((candidate) => candidate !== defaultKey)
    if (oldest === undefined) {
      break
    }
    environmentCache.delete(oldest)
    cacheRevision++
  }
  const entry: CachedEnvironment = { attemptedAt: -Infinity, lastRank: 0 }
  environmentCache.set(key, entry)
  return entry
}

export function saveLoginShellCapture(
  entry: CachedEnvironment,
  result: LoginShellEnvironmentCapture,
  rank: CachedEnvironment['lastRank']
): void {
  if (rank >= entry.lastRank) {
    entry.last = result
    entry.lastRank = rank
    cacheRevision++
  }
}
