import { useAgyMenuList, resolveAccountIds } from './use-reduced-agy-account-list'
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type {
  AntigravityAccountState,
  AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useAgyLoginChange } from '@/components/settings/accounts/providers/use-agy-login-change'
import { agyRt, useAgyRt } from '@/components/provider-accounts/use-antigravity-chat-sign-in'
import { callAntigravityAccounts } from './runtime-antigravity-accounts-client'
import { translate } from '@/i18n/i18n'
import { hostRpcErrorText } from '@/lib/host-copy/host-copy-text'

type St = AntigravityAccountState
export type AgyAccountListSnapshot = { state: St | null; error: string | null; ep?: string | null }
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
  inFlightEpoch: string | null
  coalescingTick: boolean
  rereadQueued: boolean
  rereadQuiet: boolean
  committedRenames: Map<string, CommittedRename>
}

const EMPTY_SNAPSHOT: AgyAccountListSnapshot = { state: null, error: null }
const entries = new Map<string, Entry>()
const noop = (): void => {}
const noopSub = () => noop
const emptySnap = (): AgyAccountListSnapshot => EMPTY_SNAPSHOT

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
      inFlightEpoch: null,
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
agyRt.watchStale(entries, (e) => commit(e, { ...e.snapshot, ep: null }))

export type AgyAccountListSequence = { write: number; rename: number; started: number; ep?: string }

export function refreshAgyAccountList(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  options?: RefreshAgyAccountListOptions
): Promise<AntigravityAccountState | null> {
  const key = agyAccountListKey(owner, target)
  const entry = getOrCreateEntry(key)
  const quiet = options?.quiet === true
  const epoch = agyRt.epoch(owner)
  if (entry.inFlight) {
    if ((options?.fresh && !entry.coalescingTick) || entry.inFlightEpoch !== epoch) {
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
          const state = reconcileRenames(next, renameAtStart, entry.committedRenames)
          commit(entry, { state, error: null, ep: agyRt.epoch(owner) === epoch ? epoch : null })
        }
        return entry.snapshot.state
      },
      (cause: unknown) => {
        if (entry.writeSequence === sequence) {
          const message = quiet
            ? entry.snapshot.error
            : cause instanceof Error
              ? hostRpcErrorText(cause)
              : translate(
                  'accounts.antigravity.errors.accountsLoadFailed',
                  'Antigravity accounts could not be loaded.'
                )
          if (entry.snapshot.ep || !quiet) {
            commit(entry, { state: entry.snapshot.state, error: message, ep: null })
          }
        }
        return null
      }
    )
    .finally(() => {
      if (entry.inFlight !== request) {
        return
      }
      entry.inFlight = entry.inFlightEpoch = null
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
  entry.inFlightEpoch = epoch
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
  entry.inFlight = entry.inFlightEpoch = null
  entry.rereadQueued = false
  entry.rereadQuiet = true
  commit(entry, { state: reconciled, error: null, ep: agyRt.nextEp(owner, startedAt?.ep) })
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
      error: null,
      ep: entry.snapshot.ep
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
    modeOnly?: boolean
    follow: boolean
    quiet?: boolean
    onLoginChange?: () => void
    fallback?: AgyAccountIdFallback
  }
) {
  const { usageMenu: m = false, modeOnly = false, follow, quiet = true, onLoginChange } = options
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
  const idle = modeOnly && !follow
  const sub = useCallback(
    (l: () => void) => {
      const e = getOrCreateEntry(key)
      e.fullListeners += m ? 0 : 1
      e.listeners.add(l)
      return () => ((e.fullListeners -= m ? 0 : 1), e.listeners.delete(l), pruneIfUnused(key, e))
    },
    [key, m]
  )
  const get = useCallback(
    (): AgyAccountListSnapshot => entries.get(key)?.snapshot ?? EMPTY_SNAPSHOT,
    [key]
  )
  const snapshot = useSyncExternalStore(idle ? noopSub : sub, idle ? emptySnap : get, emptySnap)
  const captureSequence = useCallback((): AgyAccountListSequence => {
    const current = entries.get(key)
    return {
      write: current?.writeSequence ?? 0,
      rename: current?.renameSequence ?? 0,
      started: current?.startedOrder ?? 0,
      ep: agyRt.epoch(stableOwner)
    }
  }, [key, stableOwner])
  const watch = !modeOnly && follow
  const reduced = useAgyMenuList(stableOwner, stableTarget, m && watch, captureSequence)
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
  const host = watch && target.runtime === 'host'
  const epoch = useAgyRt(stableOwner, key, { follow, modeOnly, menu: m, host, quiet }, fullRefresh)
  const refresh = m ? reduced.refresh : fullRefresh
  const rd = () => void refresh({ fresh: true, quiet: true })
  const fb = m ? reduced.refresh : undefined
  const shown = useAgyLoginChange(stableOwner, host, state, rd, onLoginChange ?? noop, watch, fb)
  const fresh = Boolean(!idle && snapshot.ep && snapshot.ep === epoch)
  const ids = resolveAccountIds(state, options.fallback)
  const error = snapshot.error ?? state?.listError ?? null
  return { ...snapshot, error, state, fresh, ...ids, shown, refresh, apply, captureSequence }
}
