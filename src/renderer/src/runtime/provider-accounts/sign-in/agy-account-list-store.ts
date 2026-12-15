import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import type {
  AntigravityAccountState,
  AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useAgyLoginChange } from '@/components/settings/accounts/providers/use-agy-login-change'
import { callAntigravityAccounts } from './runtime-antigravity-accounts-client'
import { onRuntimeEnvironmentsRetired } from '../../rpc/environment-revisions/runtime-environment-revision'
import { translate } from '@/i18n/i18n'
import { hostRpcErrorText } from '@/lib/host-copy/host-copy-text'
import {
  evictUnusedEntries,
  isEntryUnused,
  isExpiredSnapshot,
  reconcileRenames,
  retiredEnvironmentEntries,
  resolveAccountIds,
  withDisplayName,
  type AgyAccountIdFallback,
  type AgyAccountListSnapshot,
  type CommittedRename
} from './agy-account-list-cache'

export type { AgyAccountIdFallback, AgyAccountListSnapshot }
export type RefreshAgyAccountListOptions = { fresh?: boolean; quiet?: boolean }

type Entry = {
  snapshot: AgyAccountListSnapshot
  cachedAt: number
  followers: number
  listeners: Set<() => void>
  writeSequence: number
  renameSequence: number
  inFlight: Promise<AntigravityAccountState | null> | null
  coalescingTick: boolean
  rereadQueued: boolean
  rereadQuiet: boolean
  committedRenames: Map<string, CommittedRename>
}

const EMPTY_SNAPSHOT: AgyAccountListSnapshot = { state: null, error: null }
const entries = new Map<string, Entry>()
const noop = (): void => {}

onRuntimeEnvironmentsRetired((environmentIds) => {
  // A retired id may be re-paired to another machine; mounted readers keep the entry, so reset it.
  for (const [key, entry] of retiredEnvironmentEntries(entries, environmentIds)) {
    if (entry.listeners.size === 0) {
      entries.delete(key)
    }
    entry.writeSequence += 1
    entry.inFlight = null
    entry.rereadQueued = false
    entry.snapshot = EMPTY_SNAPSHOT
    entry.listeners.forEach((listener) => listener())
  }
})

const agyAccountListKey = (owner: RuntimeClientTarget, target: AntigravityAccountTarget): string =>
  `${owner.kind === 'local' ? 'local' : `env:${owner.environmentId}`}|${target.runtime === 'wsl' ? `wsl:${target.wslDistro ?? ''}` : 'host'}`

function getOrCreateEntry(key: string): Entry {
  evictUnusedEntries(entries)
  let entry = entries.get(key)
  if (!entry) {
    entry = {
      snapshot: EMPTY_SNAPSHOT,
      cachedAt: 0,
      followers: 0,
      listeners: new Set(),
      writeSequence: 0,
      renameSequence: 0,
      inFlight: null,
      coalescingTick: false,
      rereadQueued: false,
      rereadQuiet: true,
      committedRenames: new Map()
    }
    entries.set(key, entry)
  }
  return entry
}

const pruneIfUnused = (key: string, entry: Entry): void => {
  if (!isEntryUnused(entry)) {
    return
  }
  // Passive readers fall back to the usage stream once no follower or read holds the list.
  entry.listeners.forEach((listener) => listener())
  if (entry.snapshot.state === null || entry.snapshot.error !== null) {
    if (entry.listeners.size === 0) {
      entries.delete(key)
    }
    return
  }
  entries.delete(key)
  entries.set(key, entry)
  evictUnusedEntries(entries)
}

function commit(entry: Entry, next: AgyAccountListSnapshot): void {
  if (next.state !== null && next.error === null) {
    entry.cachedAt = Date.now()
  }
  if (entry.snapshot.state === next.state && entry.snapshot.error === next.error) {
    return
  }
  entry.snapshot = next
  entry.listeners.forEach((listener) => listener())
}

export type AgyAccountListSequence = { write: number; rename: number }

export const captureAgyAccountListSequence = (
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget
): AgyAccountListSequence => {
  const entry = entries.get(agyAccountListKey(owner, target))
  return { write: entry?.writeSequence ?? 0, rename: entry?.renameSequence ?? 0 }
}

export function refreshAgyAccountList(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  options?: RefreshAgyAccountListOptions
): Promise<AntigravityAccountState | null> {
  const key = agyAccountListKey(owner, target)
  const entry = getOrCreateEntry(key)
  const quiet = options?.quiet === true
  if (entry.inFlight) {
    if (options?.fresh && !entry.coalescingTick) {
      entry.rereadQueued = true
      entry.rereadQuiet = entry.rereadQuiet && quiet
    }
    return entry.inFlight
  }
  const sequence = entry.writeSequence
  const renameAtStart = entry.renameSequence
  entry.coalescingTick = true
  queueMicrotask(() => {
    entry.coalescingTick = false
  })
  const request = callAntigravityAccounts(owner, target, 'List')
    .then(
      (next) => {
        if (entry.writeSequence === sequence) {
          entry.writeSequence += 1
          commit(entry, {
            state: reconcileRenames(next, renameAtStart, entry.committedRenames),
            error: null
          })
        }
        return entry.snapshot.state
      },
      (cause: unknown) => {
        if (!quiet && entry.writeSequence === sequence) {
          const message =
            cause instanceof Error
              ? hostRpcErrorText(cause)
              : translate(
                  'accounts.antigravity.errors.accountsLoadFailed',
                  'Antigravity accounts could not be loaded.'
                )
          commit(entry, { state: entry.snapshot.state, error: message })
        }
        return null
      }
    )
    .finally(() => {
      if (entry.inFlight !== request) {
        return
      }
      entry.inFlight = null
      const rerun = entry.rereadQueued && entry.followers > 0
      const nextQuiet = entry.rereadQuiet
      entry.rereadQueued = false
      entry.rereadQuiet = true
      if (rerun) {
        void refreshAgyAccountList(owner, target, { quiet: nextQuiet })
        return
      }
      pruneIfUnused(key, entry)
    })
  entry.inFlight = request
  return request
}

export function applyAgyAccountList(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  state: AntigravityAccountState,
  startedAt?: AgyAccountListSequence
): void {
  const key = agyAccountListKey(owner, target)
  const entry = getOrCreateEntry(key)
  const overlapped =
    entry.inFlight !== null ||
    entry.rereadQueued ||
    (startedAt !== undefined && startedAt.write !== entry.writeSequence)
  const reconciled = reconcileRenames(state, startedAt?.rename, entry.committedRenames)
  entry.writeSequence += 1
  entry.inFlight = null
  entry.rereadQueued = false
  entry.rereadQuiet = true
  commit(entry, { state: reconciled, error: null })
  if (overlapped && entry.followers > 0) {
    void refreshAgyAccountList(owner, target, { quiet: true })
  } else {
    pruneIfUnused(key, entry)
  }
}

export function applyAgyAccountRename(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  accountId: string,
  displayName: string | null
): void {
  const key = agyAccountListKey(owner, target)
  const entry = getOrCreateEntry(key)
  entry.committedRenames.set(accountId, { afterSequence: entry.renameSequence, displayName })
  entry.renameSequence += 1
  if (entry.snapshot.state) {
    commit(entry, {
      state: withDisplayName(entry.snapshot.state, accountId, displayName),
      error: null
    })
  }
  pruneIfUnused(key, entry)
}

export function useAgyAccountList(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  options: {
    follow: boolean
    quiet?: boolean
    onLoginChange?: () => void
    fallback?: AgyAccountIdFallback
  }
) {
  const { follow, quiet = true, onLoginChange, fallback } = options
  const environmentId = owner.kind === 'environment' ? owner.environmentId : null
  const targetWslDistro = target.wslDistro ?? null
  const stableOwner = useMemo<RuntimeClientTarget>(
    () => (environmentId ? { kind: 'environment', environmentId } : { kind: 'local' }),
    [environmentId]
  )
  const stableTarget = useMemo<AntigravityAccountTarget>(
    () =>
      target.runtime === 'wsl'
        ? { runtime: 'wsl', wslDistro: targetWslDistro }
        : { runtime: 'host' },
    [target.runtime, targetWslDistro]
  )
  const key = agyAccountListKey(stableOwner, stableTarget)
  const subscribe = useCallback(
    (listener: () => void) => {
      const entry = getOrCreateEntry(key)
      entry.listeners.add(listener)
      // Passive readers see an entry only while a follower keeps it live, and a new follower never
      // sees an expired or failed list a passive reader kept.
      const expired = entry.followers === 0 && isExpiredSnapshot(entry, Date.now())
      if (follow && ++entry.followers === 1) {
        if (expired) {
          entry.snapshot = EMPTY_SNAPSHOT
        }
        entry.listeners.forEach((other) => other())
      }
      return () => {
        entry.listeners.delete(listener)
        if (follow) {
          entry.followers -= 1
        }
        pruneIfUnused(key, entry)
      }
    },
    [key, follow]
  )
  const getSnapshot = useCallback((): AgyAccountListSnapshot => {
    const entry = entries.get(key)
    // Unfollowed, passive readers fall back to the live usage stream; nobody sees an expired list.
    return !entry ||
      (!follow && isEntryUnused(entry)) ||
      (entry.followers === 0 && isExpiredSnapshot(entry, Date.now()))
      ? EMPTY_SNAPSHOT
      : entry.snapshot
  }, [key, follow])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const refresh = useCallback(
    (opts?: RefreshAgyAccountListOptions) => refreshAgyAccountList(stableOwner, stableTarget, opts),
    [stableOwner, stableTarget]
  )
  const apply = useCallback(
    (next: AntigravityAccountState, startedAt?: AgyAccountListSequence) =>
      applyAgyAccountList(stableOwner, stableTarget, next, startedAt),
    [stableOwner, stableTarget]
  )
  const captureSequence = useCallback(
    () => captureAgyAccountListSequence(stableOwner, stableTarget),
    [stableOwner, stableTarget]
  )
  useEffect(() => {
    if (follow) {
      void refresh({ fresh: true, quiet })
    }
  }, [follow, quiet, refresh])
  const shown = useAgyLoginChange(
    stableOwner,
    follow && target.runtime === 'host',
    snapshot.state,
    () => void refresh({ fresh: true, quiet: true }),
    onLoginChange ?? noop,
    follow
  )
  const ids = resolveAccountIds(snapshot.state, fallback)
  return { ...snapshot, ...ids, shown, refresh, apply, captureSequence }
}
