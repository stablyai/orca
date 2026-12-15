import type { AntigravityAccountState } from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'

export type AgyAccountListSnapshot = { state: AntigravityAccountState | null; error: string | null }
export type AgyAccountIdFallback = {
  liveAccountId?: string | null
  activeAccountId?: string | null
  selectedAccountId?: string | null
}
export type CommittedRename = { afterSequence: number; displayName: string | null }

export const STALE_REOPEN_MS = 5 * 60_000
export const MAX_CACHED_ENTRIES = 16

export type RetainableEntry = {
  snapshot: AgyAccountListSnapshot
  cachedAt: number
  followers: number
  listeners: ReadonlySet<() => void>
  inFlight: Promise<AntigravityAccountState | null> | null
}

export const isEntryUnused = (entry: RetainableEntry): boolean =>
  entry.followers === 0 && entry.inFlight === null

/** Too old or failed to show on reopen, even while a revalidation is still pending. */
export const isExpiredSnapshot = (entry: RetainableEntry, now: number): boolean =>
  entry.snapshot.state === null ||
  entry.snapshot.error !== null ||
  entry.cachedAt === 0 ||
  now - entry.cachedAt > STALE_REOPEN_MS

export const isStaleUnusedEntry = (entry: RetainableEntry, now: number): boolean =>
  isEntryUnused(entry) && isExpiredSnapshot(entry, now)

export function evictUnusedEntries<T extends RetainableEntry>(
  entries: Map<string, T>,
  now = Date.now()
): void {
  let unused = 0
  for (const [key, entry] of entries) {
    if (!isEntryUnused(entry)) {
      continue
    }
    if (isStaleUnusedEntry(entry, now)) {
      if (entry.listeners.size === 0) {
        entries.delete(key)
      }
    } else {
      unused += 1
    }
  }
  if (unused <= MAX_CACHED_ENTRIES) {
    return
  }
  for (const [key, entry] of entries) {
    if (unused <= MAX_CACHED_ENTRIES) {
      break
    }
    if (isEntryUnused(entry) && !isStaleUnusedEntry(entry, now)) {
      if (entry.listeners.size === 0) {
        entries.delete(key)
      } else {
        entry.cachedAt = 0
      }
      unused -= 1
    }
  }
}

export const withDisplayName = (
  current: AntigravityAccountState,
  accountId: string,
  displayName: string | null
): AntigravityAccountState =>
  current.accounts.some((a) => a.id === accountId)
    ? {
        ...current,
        accounts: current.accounts.map((a) =>
          a.id !== accountId
            ? a
            : displayName
              ? { ...a, displayName }
              : (({ displayName: _prev, ...rest }) => rest)(a)
        )
      }
    : current

export function reconcileRenames(
  state: AntigravityAccountState,
  startedAt: number | undefined,
  committedRenames: Map<string, CommittedRename>
): AntigravityAccountState {
  if (committedRenames.size === 0 || startedAt === undefined) {
    return state
  }
  return [...committedRenames].reduce(
    (acc, [id, rename]) =>
      startedAt <= rename.afterSequence ? withDisplayName(acc, id, rename.displayName) : acc,
    state
  )
}

export const resolveAccountIds = (
  state: AntigravityAccountState | null,
  fallback?: AgyAccountIdFallback
) =>
  !state
    ? {
        activeAccountId: fallback?.activeAccountId ?? fallback?.liveAccountId ?? null,
        selectedAccountId: fallback?.selectedAccountId ?? fallback?.liveAccountId ?? null
      }
    : state.currentAccount?.unread === true
      ? {
          activeAccountId:
            state.activeAccountId ?? fallback?.liveAccountId ?? fallback?.activeAccountId ?? null,
          selectedAccountId:
            state.selectedAccountId ??
            fallback?.liveAccountId ??
            fallback?.selectedAccountId ??
            null
        }
      : { activeAccountId: state.activeAccountId, selectedAccountId: state.selectedAccountId }

/** Entries keyed to any of the given retired runtime environments. */
export function* retiredEnvironmentEntries<T>(
  entries: Map<string, T>,
  environmentIds: readonly string[]
): Generator<[string, T]> {
  const retired = new Set(environmentIds)
  for (const [key, entry] of entries) {
    if (key.startsWith('env:') && retired.has(key.slice(4, key.indexOf('|')))) {
      yield [key, entry]
    }
  }
}
