import type {
  AntigravityAccountUsage,
  ProviderRateLimits
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { patchAntigravityAccountDisplayNames } from '../../../../../shared/agent-usage/rate-limits/antigravity-account-usage-name'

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
  /** Consecutive transient errors; each one doubles automatic retry backoff up to MAX_ERROR_BACKOFF_MS. */
  errorStreak: number
  /** True when the entry holds an interactive sign-in suppression that resists LRU eviction. */
  signInHold?: boolean
}

// Why: mirrors wsl-owner-usage-store cadence on an isolated lane so slow agy probes never block Claude/Codex.
const TTL_MS = 90_000
const UNAVAILABLE_COOLDOWN_MS = 30 * 60 * 1000
const ERROR_BACKOFF_BASE_MS = 180_000
const MAX_ERROR_BACKOFF_MS = 30 * 60 * 1000
const SWITCH_RETRY_MS = 5_000
const MAX_CACHED_DISTROS = 16
export const MAX_WSL_ANTIGRAVITY_SWITCH_RETRIES = 4

type Flight = {
  promise: Promise<void>
  force: boolean
  stale: boolean
  displayNameOverrides?: Map<string, string | null>
}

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
  // Prefer evicting unobserved entries without an active sign-in hold before touching held distros.
  for (const [key, entry] of entries) {
    if (entries.size <= MAX_CACHED_DISTROS) {
      return
    }
    if (!listenersByKey.has(key) && !entry.signInHold) {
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

function nextErrorBackoff(
  key: string,
  finishedAt: number
): {
  expiresAt: number
  errorStreak: number
} {
  const errorStreak = (entries.get(key)?.errorStreak ?? 0) + 1
  const backoffMs = Math.min(ERROR_BACKOFF_BASE_MS * 2 ** (errorStreak - 1), MAX_ERROR_BACKOFF_MS)
  return { expiresAt: finishedAt + backoffMs, errorStreak }
}

/** Reads a WSL distro's Antigravity usage on its own lane; forced refreshes lift sign-in holds and cooldowns. */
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
      // Supersede the automatic probe immediately so main aborts any abandoned WSL child process.
      detachInFlight(key)
    } else {
      return running.promise
    }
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
            attempts: 0,
            errorStreak: 0
          })
          return
        }
        const accounts = flight.displayNameOverrides
          ? patchAntigravityAccountDisplayNames(result.accounts, flight.displayNameOverrides)
          : result.accounts
        if (result.switched) {
          if (!listenersByKey.has(key)) {
            entries.delete(key)
            return
          }
          const attempts = entries.get(key)?.attempts ?? 0
          const wait = Math.min(SWITCH_RETRY_MS * 2 ** attempts, TTL_MS)
          storeEntry(key, {
            usage: { kind: 'pending' },
            accounts,
            expiresAt: finishedAt + wait,
            attempts: attempts + 1,
            errorStreak: 0
          })
          return
        }
        const reading = result.reading
        if (!reading) {
          if (!listenersByKey.has(key)) {
            return
          }
          const { expiresAt, errorStreak } = nextErrorBackoff(key, finishedAt)
          storeEntry(key, {
            usage: { kind: 'read', reading: null },
            accounts,
            expiresAt,
            attempts: 0,
            errorStreak
          })
          return
        }
        const holdUntil = reading.usageMetadata?.retryAtMs ?? 0
        // Absent, stopped, or signed-out WSL agy backs off to a long cooldown (indefinite only for interactive sign-in holds).
        const backoff = reading.status === 'error' ? nextErrorBackoff(key, finishedAt) : null
        const cooldown =
          finishedAt + (reading.status === 'unavailable' ? UNAVAILABLE_COOLDOWN_MS : TTL_MS)
        const baseExpiry = backoff ? backoff.expiresAt : cooldown
        const holdThreshold = backoff ? finishedAt + MAX_ERROR_BACKOFF_MS : cooldown
        storeEntry(key, {
          usage: { kind: 'read', reading },
          accounts,
          expiresAt: Math.max(baseExpiry, holdUntil),
          attempts: 0,
          errorStreak: backoff?.errorStreak ?? 0,
          signInHold: holdUntil > holdThreshold
        })
      },
      () => {
        if (flight.stale || !listenersByKey.has(key)) {
          return
        }
        const { expiresAt, errorStreak } = nextErrorBackoff(key, Date.now())
        storeEntry(key, {
          usage: { kind: 'failed', reason: 'unreachable' },
          accounts: [],
          expiresAt,
          attempts: 0,
          errorStreak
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

function invalidateKey(key: string, distro?: string, forceProbe = true): void {
  detachInFlight(key)
  const previous = entries.get(key)
  if (!listenersByKey.has(key) && (forceProbe || !previous)) {
    entries.delete(key)
    distroByKey.delete(key)
    return
  }
  // Drop cached accounts too so stale active flags cannot override a freshly listed switch.
  // A drop-only invalidation keeps the prior expiry/hold and any pending switch-retry
  // obligation: stale attribution goes away without permission to force a probe past the
  // renderer's cooldown or sign-in hold, and without stranding the scheduled retry. The
  // same preservation holds with no subscriber, so the next subscriber inherits the hold.
  // A failed entry carries no attribution, and a held entry keeps its unavailable
  // reading (sign-in guidance), so a drop leaves both (and their backoff/hold) intact.
  const keepPrevious =
    !forceProbe && previous && (previous.signInHold || previous.usage.kind === 'failed')
  storeEntry(key, {
    usage: keepPrevious ? (previous?.usage ?? { kind: 'pending' }) : { kind: 'pending' },
    accounts: [],
    expiresAt: forceProbe ? 0 : (previous?.expiresAt ?? 0),
    attempts: forceProbe ? 0 : (previous?.attempts ?? 0),
    errorStreak: previous?.errorStreak ?? 0,
    ...(previous?.signInHold ? { signInHold: true } : {})
  })
  const targetDistro = distro ?? distroByKey.get(key)
  if (forceProbe && targetDistro) {
    void requestWslAntigravityOwnerUsage(targetDistro, true)
  }
}

/** Clears cached quota and active accounts after a WSL Antigravity account mutation; null preserves sign-in holds on other distros. */
export function invalidateWslAntigravityOwnerUsage(distro: string | null, forceProbe = true): void {
  if (!distro?.trim()) {
    const allKeys = new Set([...entries.keys(), ...inFlight.keys(), ...listenersByKey.keys()])
    for (const key of allKeys) {
      if (forceProbe && entries.get(key)?.signInHold) {
        continue
      }
      invalidateKey(key, undefined, forceProbe)
    }
    return
  }
  invalidateKey(wslAntigravityOwnerKey(distro), distro, forceProbe)
}

/** Clears only the given distro's cache; an unresolved distro clears nothing (never every cache). */
export function clearWslAntigravityCache(distro: string | null | undefined, force = true): void {
  const trimmed = distro?.trim()
  if (trimmed) {
    invalidateWslAntigravityOwnerUsage(trimmed, force)
  }
}

/** Updates one account's cached display name in place and preserves it across older in-flight replies. */
export function updateWslAntigravityAccountDisplayName(
  distro: string | null,
  accountId: string,
  displayName: string | null
): void {
  const keys = distro?.trim()
    ? [wslAntigravityOwnerKey(distro)]
    : [...new Set([...entries.keys(), ...inFlight.keys()])]
  const override = new Map([[accountId, displayName]])
  for (const key of keys) {
    const running = inFlight.get(key)
    if (running) {
      running.displayNameOverrides ??= new Map()
      running.displayNameOverrides.set(accountId, displayName)
    }
    const entry = entries.get(key)
    if (!entry) {
      continue
    }
    const accounts = patchAntigravityAccountDisplayNames(entry.accounts, override)
    if (accounts !== entry.accounts) {
      storeEntry(key, { ...entry, accounts })
    }
  }
}
