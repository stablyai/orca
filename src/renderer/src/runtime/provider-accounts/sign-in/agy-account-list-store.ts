import { useAgyMenuList, resolveAccountIds } from './use-reduced-agy-account-list'
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import type {
  AntigravityAccountState,
  AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useAgyLoginChange } from '@/runtime/provider-accounts/sign-in/use-agy-login-change'
import { callAntigravityAccounts } from './runtime-antigravity-accounts-client'
import { translate } from '@/i18n/i18n'
import { hostRpcErrorText } from '@/lib/host-copy/host-copy-text'

export type AgyAccountListSnapshot = { state: AntigravityAccountState | null; error: string | null }
export type AgyAccountIdFallback = {
  liveAccountId?: string | null
  activeAccountId?: string | null
  selectedAccountId?: string | null
}
export type RefreshAgyAccountListOptions = { fresh?: boolean; quiet?: boolean }

type CommittedRename = { afterSequence: number; displayName: string | null }
type Entry = {
  snapshot: AgyAccountListSnapshot
  fullListeners: number
  listeners: Set<() => void>
  writeSequence: number
  startedOrder: number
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

const agyAccountListKey = (owner: RuntimeClientTarget, target: AntigravityAccountTarget): string =>
  `${owner.kind === 'local' ? 'local' : `env:${owner.environmentId}`}|${target.runtime === 'wsl' ? `wsl:${target.wslDistro ?? ''}` : 'host'}`

function getOrCreateEntry(key: string): Entry {
  let entry = entries.get(key)
  if (!entry) {
    entry = {
      snapshot: EMPTY_SNAPSHOT,
      fullListeners: 0,
      listeners: new Set(),
      writeSequence: 0,
      startedOrder: 0,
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
  if (entry.listeners.size === 0 && entry.inFlight === null) {
    entries.delete(key)
  }
}

const withDisplayName = (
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

function reconcileRenames(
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

function commit(entry: Entry, next: AgyAccountListSnapshot): void {
  entry.snapshot = next
  entry.listeners.forEach((listener) => listener())
}

export type AgyAccountListSequence = { write: number; rename: number; started: number }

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
  // Order shared reads by start so a late Settings reply cannot replace a newer menu login.
  const order = ++entry.startedOrder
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
          entry.writeSequence = order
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
      const rerun = entry.rereadQueued && entry.fullListeners > 0
      const nextQuiet = entry.rereadQuiet
      entry.rereadQueued = false
      entry.rereadQuiet = true
      if (rerun) {
        void refreshAgyAccountList(owner, target, { quiet: nextQuiet })
      } else {
        pruneIfUnused(key, entry)
      }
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
  entry.writeSequence = ++entry.startedOrder
  entry.inFlight = null
  entry.rereadQueued = false
  entry.rereadQuiet = true
  commit(entry, { state: reconciled, error: null })
  if (overlapped && entry.fullListeners > 0) {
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
  } else {
    commit(entry, { ...entry.snapshot })
  }
  pruneIfUnused(key, entry)
}

export function useAgyAccountList(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  options: {
    usageMenu?: boolean
    follow: boolean
    quiet?: boolean
    onLoginChange?: () => void
    fallback?: AgyAccountIdFallback
  }
) {
  const { usageMenu = false, follow, quiet = true, onLoginChange, fallback } = options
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
      if (!usageMenu) {
        entry.fullListeners++
      }
      entry.listeners.add(listener)
      return () => {
        if (!usageMenu) {
          entry.fullListeners--
        }
        entry.listeners.delete(listener)
        pruneIfUnused(key, entry)
      }
    },
    [key, usageMenu]
  )
  const getSnapshot = useCallback(
    (): AgyAccountListSnapshot => entries.get(key)?.snapshot ?? EMPTY_SNAPSHOT,
    [key]
  )
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const captureSequence = useCallback((): AgyAccountListSequence => {
    const current = entries.get(key)
    return {
      write: current?.writeSequence ?? 0,
      rename: current?.renameSequence ?? 0,
      started: current?.startedOrder ?? 0
    }
  }, [key])
  const reduced = useAgyMenuList(stableOwner, stableTarget, usageMenu && follow, captureSequence)
  const entry = entries.get(key)
  const local = reduced.answer
  const state =
    local && entry && local.sequence.started >= entry.writeSequence
      ? reconcileRenames(local.state, local.sequence.rename, entry.committedRenames)
      : snapshot.state
  const fullRefresh = useCallback(
    (opts?: RefreshAgyAccountListOptions) => refreshAgyAccountList(stableOwner, stableTarget, opts),
    [stableOwner, stableTarget]
  )
  const apply = useCallback(
    (next: AntigravityAccountState, startedAt?: AgyAccountListSequence) =>
      applyAgyAccountList(stableOwner, stableTarget, next, startedAt),
    [stableOwner, stableTarget]
  )
  useEffect(() => {
    if (follow && !usageMenu) {
      void fullRefresh({ fresh: true, quiet })
    }
  }, [follow, quiet, fullRefresh, usageMenu])
  const refresh = usageMenu ? reduced.refresh : fullRefresh
  const shown = useAgyLoginChange(
    stableOwner,
    follow && target.runtime === 'host',
    state,
    () => void refresh({ fresh: true, quiet: true }),
    onLoginChange ?? noop,
    follow,
    usageMenu ? reduced.refresh : undefined
  )
  const ids = resolveAccountIds(state, fallback)
  return { ...snapshot, state, ...ids, shown, refresh, apply, getSnapshot, captureSequence }
}
