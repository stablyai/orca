import type {
  ProviderRateLimits,
  TargetUsageReadProvider
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isSystemDefaultUsageProvider } from '#shared/agent-usage/rate-limits/system-default-usage-provider'
import { isStoppedWslUsage } from './wsl-stopped-usage-reading'
import { manualLoginsHeld, usageAfterRead, type ManualUsageLogin } from './wsl-manual-usage-reading'

/** One provider's distro reading, or why this desktop has none for it. */
export type WslProviderUsage =
  | { kind: 'read'; reading: ProviderRateLimits | null }
  | { kind: 'failed'; reason: 'unreachable' | 'unsupported-owner' }
  /** Requested, but main could not say whose reading it took. */
  | { kind: 'pending' }

export type WslProviderUsageEntry = {
  usage: WslProviderUsage
  expiresAt: number
  retryAt: number
  /** Unattributed re-reads in a row; each one doubles the wait, up to the TTL. */
  attempts: number
  /** Consecutive transient errors (Copilot and Grok backoff); doubles wait up to MAX_ERROR_BACKOFF_MS. */
  errorStreak?: number
  /** Set on an explicit reading taken while automatic usage was off: automatic skips keep the
   *  reading only while the distro still holds this login. */
  manualLogin?: ManualUsageLogin
}

/** The account each wanted provider currently has selected for the distro. */
export type WslProviderSelection = Partial<Record<TargetUsageReadProvider, string | null>>

// Why: this read bypasses the poller, so it owns its cadence and honours the provider's Retry-After.
const TTL_MS = 90_000
const UNAVAILABLE_COOLDOWN_MS = 30 * 60 * 1000
const ERROR_BACKOFF_BASE_MS = 180_000
const MAX_ERROR_BACKOFF_MS = 30 * 60 * 1000
// Why: a reading main could not attribute (switch mid-read) re-reads soon rather than never.
const UNATTRIBUTED_RETRY_MS = 5_000
// Why: a bogus Retry-After must not block forced refreshes or overflow the expiry timer.
const MAX_RETRY_AFTER_MS = 6 * 60 * 60 * 1000
// Why: cap automatic retries so a permanently unattributable read cannot loop forever.
export const MAX_UNATTRIBUTED_RETRY_ATTEMPTS = 4
const PROVIDERS: readonly TargetUsageReadProvider[] = ['claude', 'codex', 'copilot', 'grok']

const entries = new Map<string, WslProviderUsageEntry>()
const inFlight = new Map<string, { promise: Promise<void>; force: boolean }>()
const listenersByKey = new Map<string, Set<() => void>>()

/** Readings are keyed by the account they were taken for, so another account's never matches. */
export function wslProviderUsageKey(
  distro: string,
  provider: TargetUsageReadProvider,
  accountId: string | null
): string {
  return JSON.stringify([distro, provider, accountId])
}

export function subscribeWslOwnerUsage(key: string, listener: () => void): () => void {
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
      entries.delete(key)
    }
  }
}

export function readWslProviderUsage(key: string | null): WslProviderUsageEntry | null {
  return key ? (entries.get(key) ?? null) : null
}

export function isUnattributedRetryPending(entry: WslProviderUsageEntry | null): boolean {
  return entry !== null && entry.attempts > 0 && entry.attempts <= MAX_UNATTRIBUTED_RETRY_ATTEMPTS
}

function boundedRetryAt(usage: WslProviderUsage, now: number): number {
  // Codex readings never carry retryAtMs: its fetcher has no 429 or Retry-After handling.
  const header = usage.kind === 'read' ? (usage.reading?.usageMetadata?.retryAtMs ?? 0) : 0
  return Math.min(header, now + MAX_RETRY_AFTER_MS)
}

const STABLE_UNAVAILABLE_KINDS = new Set([
  'missing-credentials',
  'cli-unavailable',
  'usage-unavailable',
  'no-subscription'
])

/** Preserve last ok reading across transient outages (e.g. wake before network) for the same login. */
function usageKeptAfterFailure(
  existing: WslProviderUsageEntry | undefined,
  reading: ProviderRateLimits | undefined
): WslProviderUsage | null {
  const previous = existing?.usage.kind === 'read' ? existing.usage.reading : null
  if (!existing || !previous) {
    return null
  }
  const stopped = isStoppedWslUsage(previous)
  // The distro answered this time, so its old reason no longer holds.
  const kept: WslProviderUsage = stopped
    ? { kind: 'read', reading: { ...previous, error: reading?.error ?? null } }
    : existing.usage
  const metadata = reading?.usageMetadata
  if (reading?.status === 'unavailable') {
    const before = previous.usageMetadata?.authProvenance
    const now = metadata?.authProvenance
    const sameLogin = !now || !before || now === before
    return (previous.status === 'ok' || stopped) && sameLogin ? kept : null
  }
  // A read that failed before reaching the sign-in says nothing against the account last seen.
  return !metadata?.account?.id && previous.usageMetadata?.account?.id ? kept : null
}

function systemDefaultEntryForStore(
  key: string,
  usage: WslProviderUsage,
  now: number,
  retryAt: number
): WslProviderUsageEntry {
  const existing = entries.get(key)
  const reading = usage.kind === 'read' ? usage.reading : undefined
  const stopped = isStoppedWslUsage(reading)
  if (reading === null || reading?.status === 'ok' || stopped) {
    // Plain TTL: stopped distros / policy skips recover at normal cadence; ok resets errorStreak.
    return {
      usage,
      expiresAt: Math.max(now + TTL_MS, retryAt),
      retryAt,
      attempts: 0,
      errorStreak: reading === null || stopped ? (existing?.errorStreak ?? 0) : 0
    }
  }
  const failureKind = reading?.usageMetadata?.failureKind
  if (
    reading?.status === 'unavailable' &&
    (failureKind === undefined || STABLE_UNAVAILABLE_KINDS.has(failureKind))
  ) {
    return {
      usage,
      expiresAt: Math.max(now + UNAVAILABLE_COOLDOWN_MS, retryAt),
      retryAt,
      attempts: 0,
      errorStreak: 0
    }
  }
  const errorStreak = (existing?.errorStreak ?? 0) + 1
  const backoffMs = Math.min(ERROR_BACKOFF_BASE_MS * 2 ** (errorStreak - 1), MAX_ERROR_BACKOFF_MS)
  return {
    usage: usageKeptAfterFailure(existing, reading) ?? usage,
    expiresAt: Math.max(now + backoffMs, retryAt),
    retryAt,
    attempts: 0,
    errorStreak
  }
}

function store(
  provider: TargetUsageReadProvider,
  key: string,
  usage: WslProviderUsage,
  touched: Set<string>,
  manualLogin?: ManualUsageLogin
): number {
  const now = Date.now()
  const retryAt = boundedRetryAt(usage, now)
  // Why: drop readings whose owner or account is no longer observed so retired keys cannot accumulate.
  if (!listenersByKey.has(key)) {
    return retryAt
  }
  // Why never: a client that cannot read the distro (web) will not gain the ability by polling.
  const unsupported = usage.kind === 'failed' && usage.reason === 'unsupported-owner'
  const entry = unsupported
    ? { usage, expiresAt: Infinity, retryAt, attempts: 0, errorStreak: 0 }
    : isSystemDefaultUsageProvider(provider)
      ? systemDefaultEntryForStore(key, usage, now, retryAt)
      : { usage, expiresAt: Math.max(now + TTL_MS, retryAt), retryAt, attempts: 0, manualLogin }
  entries.set(key, entry)
  touched.add(key)
  return retryAt
}

/** Keeps any current reading but makes it due again with backoff, so an unattributed read is retried. */
function markUnattributed(key: string, touched: Set<string>, retryAt = 0): void {
  if (!listenersByKey.has(key)) {
    return
  }
  const existing = entries.get(key)
  const attempts = existing?.attempts ?? 0
  const wait = Math.min(UNATTRIBUTED_RETRY_MS * 2 ** attempts, TTL_MS)
  // Why retained: a later unattributed read must not make the key due before a kept Retry-After.
  const retained = Math.max(existing?.retryAt ?? 0, retryAt)
  const due = Math.max(Date.now() + wait, retained)
  entries.set(key, {
    usage: existing?.usage ?? { kind: 'pending' },
    expiresAt: due,
    retryAt: retained,
    attempts: attempts + 1,
    manualLogin: existing?.manualLogin
  })
  touched.add(key)
}

/** The distro runs again: what it refused while stopped is due now. */
export function rereadStoppedWslOwnerUsage(distro: string, selection: WslProviderSelection): void {
  for (const provider of PROVIDERS) {
    const key = wslProviderUsageKey(distro, provider, selection[provider] ?? null)
    const entry = entries.get(key)
    const reading = entry?.usage.kind === 'read' ? entry.usage.reading : undefined
    if (entry && (reading === null || isStoppedWslUsage(reading))) {
      entries.set(key, { ...entry, expiresAt: 0 })
    }
  }
  void requestWslOwnerUsage(distro, selection)
}

/** Reads the wanted providers that are due; a forced read still waits out an active Retry-After. */
export function requestWslOwnerUsage(
  distro: string,
  selection: WslProviderSelection,
  force = false
): Promise<void> {
  const now = Date.now()
  const due = new Map<TargetUsageReadProvider, string>()
  const queuedByFlight = new Map<Promise<void>, WslProviderSelection>()
  const waiting = new Set<Promise<void>>()
  for (const provider of PROVIDERS) {
    if (!(provider in selection)) {
      continue
    }
    const account = selection[provider] ?? null
    const key = wslProviderUsageKey(distro, provider, account)
    const entry = entries.get(key)
    if (entry && now < (force ? entry.retryAt : entry.expiresAt)) {
      continue
    }
    const running = inFlight.get(key)
    if (!running) {
      due.set(provider, key)
    } else {
      waiting.add(running.promise)
      if (force && !running.force) {
        let queued = queuedByFlight.get(running.promise)
        if (!queued) {
          queued = {}
          queuedByFlight.set(running.promise, queued)
        }
        queued[provider] = account
      }
    }
  }
  // Why separate reads: Copilot's and Grok's distro commands are slower and must not hold Claude/Codex.
  for (const [provider, key] of due) {
    if (isSystemDefaultUsageProvider(provider)) {
      due.delete(provider)
      waiting.add(readWslUsageBatch(distro, new Map([[provider, key]]), force))
    }
  }
  if (due.size > 0) {
    waiting.add(readWslUsageBatch(distro, due, force))
  }
  // Why per-flight replay: a queued forced Claude/Codex read must start when its own flight settles, not behind a slower provider.
  for (const [flight, queued] of queuedByFlight) {
    waiting.add(
      flight.then(async () => {
        for (const provider of PROVIDERS) {
          if (
            provider in queued &&
            !listenersByKey.has(wslProviderUsageKey(distro, provider, queued[provider] ?? null))
          ) {
            delete queued[provider]
          }
        }
        if (Object.keys(queued).length > 0) {
          await requestWslOwnerUsage(distro, queued, true)
        }
      })
    )
  }
  if (waiting.size === 0) {
    return Promise.resolve()
  }
  return Promise.all(waiting).then(() => undefined)
}

function readWslUsageBatch(
  distro: string,
  due: ReadonlyMap<TargetUsageReadProvider, string>,
  force: boolean
): Promise<void> {
  const touched = new Set<string>()
  const target = { runtime: 'wsl', wslDistro: distro } as const
  const rateLimits = window.api.rateLimits
  const providers = [...due.keys()]
  const heldLogins = force ? null : manualLoginsHeld(due, entries, Date.now())
  const read = force
    ? rateLimits.readUsageForRuntimeTarget(target, providers, true)
    : heldLogins
      ? rateLimits.readUsageForRuntimeTarget(target, providers, false, heldLogins)
      : rateLimits.readUsageForRuntimeTarget(target, providers)
  const request = read
    .then(
      (read) => {
        for (const [provider, requested] of due) {
          const attributed = read?.[provider]
          if (!read) {
            store(provider, requested, { kind: 'failed', reason: 'unsupported-owner' }, touched)
          } else if (attributed) {
            const key = wslProviderUsageKey(distro, provider, attributed.accountId)
            // Why requested: the held login was sent for that key, so it says nothing about another.
            const heldLoginChecked = key === requested
            const { reading, manualLogin } = usageAfterRead(
              provider,
              entries.get(key),
              attributed,
              { force, heldLoginChecked },
              Date.now()
            )
            const retryAt = store(provider, key, { kind: 'read', reading }, touched, manualLogin)
            if (key !== requested) {
              // Why carry retryAt: a 429 for that account still applies to the next read.
              markUnattributed(requested, touched, retryAt)
            }
          } else {
            markUnattributed(requested, touched)
          }
        }
      },
      () => {
        for (const [provider, key] of due) {
          store(provider, key, { kind: 'failed', reason: 'unreachable' }, touched)
        }
      }
    )
    .finally(() => {
      for (const key of due.values()) {
        inFlight.delete(key)
      }
      for (const key of touched) {
        listenersByKey.get(key)?.forEach((listener) => listener())
      }
    })
  const flight = { promise: request, force }
  for (const key of due.values()) {
    inFlight.set(key, flight)
  }
  return request
}
