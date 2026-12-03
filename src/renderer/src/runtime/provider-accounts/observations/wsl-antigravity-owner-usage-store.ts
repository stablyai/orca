import type {
  AntigravityAccountUsage,
  ProviderRateLimits
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'

/** One WSL distro's Antigravity reading, or why this desktop has none for it. */
export type WslAntigravityUsage =
  | { kind: 'read'; reading: ProviderRateLimits | null }
  | { kind: 'failed'; reason: 'unreachable' | 'unsupported-owner' }
  | { kind: 'pending' }

export type WslAntigravityUsageEntry = {
  usage: WslAntigravityUsage
  accounts: AntigravityAccountUsage[]
  expiresAt: number
  /** Consecutive mid-fetch login switches; each one doubles the retry wait up to the TTL. */
  attempts: number
}

// Why: mirrors wsl-owner-usage-store cadence on an isolated lane so slow agy probes never block Claude/Codex.
const TTL_MS = 90_000
const SWITCH_RETRY_MS = 5_000
const MAX_CACHED_DISTROS = 16
export const MAX_WSL_ANTIGRAVITY_SWITCH_RETRIES = 4

type Flight = { promise: Promise<void>; force: boolean; stale: boolean }

const entries = new Map<string, WslAntigravityUsageEntry>()
const inFlight = new Map<string, Flight>()
const listenersByKey = new Map<string, Set<() => void>>()
const distroByKey = new Map<string, string>()

export function wslAntigravityOwnerKey(distro: string): string {
  return distro.trim().toLowerCase()
}

function detachInFlight(key: string): void {
  const running = inFlight.get(key)
  if (running) {
    running.stale = true
    inFlight.delete(key)
  }
}

function pruneUnobservedEntries(): void {
  if (entries.size <= MAX_CACHED_DISTROS) {
    return
  }
  const now = Date.now()
  // Prefer evicting unobserved entries without an active sign-in hold before touching held distros.
  for (const [key, entry] of entries) {
    if (entries.size <= MAX_CACHED_DISTROS) {
      return
    }
    if (!listenersByKey.has(key) && entry.expiresAt <= now + TTL_MS) {
      entries.delete(key)
      if (!inFlight.has(key)) {
        distroByKey.delete(key)
      }
    }
  }
  for (const key of entries.keys()) {
    if (entries.size <= MAX_CACHED_DISTROS) {
      return
    }
    if (!listenersByKey.has(key)) {
      entries.delete(key)
      if (!inFlight.has(key)) {
        distroByKey.delete(key)
      }
    }
  }
}

export function subscribeWslAntigravityOwnerUsage(key: string, listener: () => void): () => void {
  let set = listenersByKey.get(key)
  if (!set) {
    set = new Set()
    listenersByKey.set(key, set)
  }
  const current = set
  current.add(listener)
  return () => {
    current.delete(listener)
    if (current.size === 0 && listenersByKey.get(key) === current) {
      listenersByKey.delete(key)
      // Preserve in-flight probes and sign-in holds across workspace switches; bound map growth via LRU.
      pruneUnobservedEntries()
    }
  }
}

export function readWslAntigravityOwnerUsage(key: string | null): WslAntigravityUsageEntry | null {
  return key ? (entries.get(key) ?? null) : null
}

export function isWslAntigravitySwitchRetryPending(
  entry: WslAntigravityUsageEntry | null
): boolean {
  return (
    entry !== null && entry.attempts > 0 && entry.attempts <= MAX_WSL_ANTIGRAVITY_SWITCH_RETRIES
  )
}

function notifyKey(key: string): void {
  listenersByKey.get(key)?.forEach((listener) => listener())
}

function storeEntry(key: string, entry: WslAntigravityUsageEntry): void {
  // Refresh insertion order so active distros stay newest for LRU pruning.
  entries.delete(key)
  entries.set(key, entry)
  pruneUnobservedEntries()
  notifyKey(key)
}

/** Reads a WSL distro's Antigravity usage on its own lane; forced refreshes lift sign-in holds. */
export function requestWslAntigravityOwnerUsage(distro: string, force = false): Promise<void> {
  const key = wslAntigravityOwnerKey(distro)
  distroByKey.set(key, distro)
  const now = Date.now()
  const entry = entries.get(key)
  if (!force && entry && now < entry.expiresAt) {
    return Promise.resolve()
  }
  const running = inFlight.get(key)
  if (running) {
    if (force && !running.force) {
      return running.promise.then(async () => {
        if (listenersByKey.has(key)) {
          await requestWslAntigravityOwnerUsage(distro, true)
        }
      })
    }
    return running.promise
  }

  const target = { runtime: 'wsl', wslDistro: distro } as const
  const readTarget = window.api.rateLimits?.readAntigravityUsageForTarget
  const readPromise = readTarget ? readTarget(target, force) : Promise.resolve(null)

  const flight: Flight = {
    force,
    stale: false,
    promise: Promise.resolve()
  }
  const request = readPromise
    .then(
      (result) => {
        if (flight.stale) {
          return
        }
        const finishedAt = Date.now()
        if (!result) {
          if (!listenersByKey.has(key)) {
            return
          }
          storeEntry(key, {
            usage: { kind: 'failed', reason: 'unsupported-owner' },
            accounts: [],
            expiresAt: Infinity,
            attempts: 0
          })
          return
        }
        if (result.switched) {
          if (!listenersByKey.has(key)) {
            entries.delete(key)
            return
          }
          const attempts = entries.get(key)?.attempts ?? 0
          const wait = Math.min(SWITCH_RETRY_MS * 2 ** attempts, TTL_MS)
          storeEntry(key, {
            usage: { kind: 'pending' },
            accounts: result.accounts,
            expiresAt: finishedAt + wait,
            attempts: attempts + 1
          })
          return
        }
        // Interactive sign-in holds (MAX_SAFE_INTEGER) suppress automatic polls until a user refresh,
        // even if the user switched away while the probe ran and later returned to this distro.
        const holdUntil = result.reading?.usageMetadata?.retryAtMs ?? 0
        storeEntry(key, {
          usage: { kind: 'read', reading: result.reading },
          accounts: result.accounts,
          expiresAt: Math.max(finishedAt + TTL_MS, holdUntil),
          attempts: 0
        })
      },
      () => {
        if (flight.stale || !listenersByKey.has(key)) {
          return
        }
        storeEntry(key, {
          usage: { kind: 'failed', reason: 'unreachable' },
          accounts: [],
          expiresAt: Date.now() + TTL_MS,
          attempts: 0
        })
      }
    )
    .finally(() => {
      if (inFlight.get(key) === flight) {
        inFlight.delete(key)
      }
    })

  flight.promise = request
  inFlight.set(key, flight)
  return request
}

function invalidateKey(key: string, distro?: string): void {
  detachInFlight(key)
  if (!listenersByKey.has(key)) {
    entries.delete(key)
    distroByKey.delete(key)
    return
  }
  // Drop cached accounts too so stale active flags cannot override a freshly listed switch.
  storeEntry(key, {
    usage: { kind: 'pending' },
    accounts: [],
    expiresAt: 0,
    attempts: 0
  })
  const targetDistro = distro ?? distroByKey.get(key)
  if (targetDistro) {
    void requestWslAntigravityOwnerUsage(targetDistro, true)
  }
}

/** Clears cached quota and active accounts after a WSL Antigravity account mutation; null invalidates all distros. */
export function invalidateWslAntigravityOwnerUsage(distro: string | null): void {
  if (!distro?.trim()) {
    const allKeys = new Set([...entries.keys(), ...inFlight.keys(), ...listenersByKey.keys()])
    for (const key of allKeys) {
      invalidateKey(key)
    }
    return
  }
  invalidateKey(wslAntigravityOwnerKey(distro), distro)
}
