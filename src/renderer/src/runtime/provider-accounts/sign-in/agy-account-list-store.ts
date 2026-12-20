import type {
  AntigravityAccountState,
  AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callAntigravityAccounts } from './runtime-antigravity-accounts-client'
import { invalidateWslAntigravityOwnerUsage } from '../observations/wsl-antigravity-owner-usage-store'
import { reconcileRenames, withDisplayName, type CommittedRename } from './agy-account-list-renames'
import { translate } from '@/i18n/i18n'
import { hostRpcErrorText } from '@/lib/host-copy/host-copy-text'
import {
  addPinnedDistros,
  carriedJoinerOptions,
  collectPinnedDistros,
  pinnedDistrosExcept,
  unionPinnedDistros
} from './pinned-wsl-distros'

export type AgyAccountListSnapshot = { state: AntigravityAccountState | null; error: string | null }
export type AgyAccountIdFallback = {
  liveAccountId?: string | null
  activeAccountId?: string | null
  selectedAccountId?: string | null
}
export type RefreshAgyAccountListOptions = {
  fresh?: boolean
  quiet?: boolean
  invalidateWslCache?: boolean
  dropWslCache?: boolean
  /** Concrete distro a forced invalidation targets, overriding the distro this List resolves. */
  invalidateWslDistro?: string
  /** Concrete distros a forced invalidation targets, overriding the distro this List resolves. */
  invalidateWslDistros?: readonly string[]
  /** Distro an earlier coalesced read already force-invalidated; skip repeating it for that distro. */
  invalidateConsumedDistro?: string
  /** Distros an earlier coalesced read already force-invalidated; skip repeating them for those distros. */
  invalidateConsumedDistros?: readonly string[]
  /** Distro an earlier coalesced read already dropped/invalidated; skip repeating the drop for it. */
  dropConsumedDistro?: string
}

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
  /** OR-accumulated from callers joining the in-flight or queued read. */
  invalidateWslOnList: boolean
  invalidateWslDistrosOnList: Set<string>
  dropWslOnList: boolean
  committedRenames: Map<string, CommittedRename>
}

const EMPTY_SNAPSHOT: AgyAccountListSnapshot = { state: null, error: null }
const entries = new Map<string, Entry>()

export const agyAccountListKey = (
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget
): string =>
  `${owner.kind === 'local' ? 'local' : `env:${owner.environmentId}`}|${target.runtime === 'wsl' ? `wsl:${target.wslDistro ?? ''}` : 'host'}`

export function getAgyAccountListEntry(key: string): Entry | undefined {
  return entries.get(key)
}

export function getOrCreateEntry(key: string): Entry {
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
      invalidateWslOnList: false,
      invalidateWslDistrosOnList: new Set(),
      dropWslOnList: false,
      committedRenames: new Map()
    }
    entries.set(key, entry)
  }
  return entry
}

export const pruneIfUnused = (key: string, entry: Entry): void => {
  if (entry.listeners.size === 0 && entry.inFlight === null) {
    entries.delete(key)
  }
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
    if (options?.invalidateWslCache) {
      entry.invalidateWslOnList = true
    }
    addPinnedDistros(
      entry.invalidateWslDistrosOnList,
      options?.invalidateWslDistro,
      options?.invalidateWslDistros
    )
    if (options?.dropWslCache) {
      entry.dropWslOnList = true
    }
    if (options?.fresh && !entry.coalescingTick) {
      entry.rereadQueued = true
      entry.rereadQuiet = entry.rereadQuiet && quiet
      // A fresh caller must settle on the queued rerun, not the read it joined, so work
      // sequenced after this call (quota dispatch) targets the rerun's resolved distro.
      // When no rerun starts (e.g. the last listener left), settle on this read's own
      // result: a failed read must report null, never the preserved snapshot.
      const first = entry.inFlight
      return first.then((settled) => entry.inFlight ?? settled)
    }
    return entry.inFlight
  }
  // The starter's flag is consumed by the client for this read; only joiners accumulate below.
  entry.invalidateWslOnList = false
  entry.invalidateWslDistrosOnList.clear()
  entry.dropWslOnList = false
  const startedWithInvalidate = options?.invalidateWslCache === true
  const startedWithDrop = options?.dropWslCache === true && !startedWithInvalidate
  const startedPins = collectPinnedDistros(
    options?.invalidateWslDistro,
    options?.invalidateWslDistros
  )
  const startedConsumedPins = collectPinnedDistros(
    options?.invalidateConsumedDistro,
    options?.invalidateConsumedDistros
  )
  const startedConsumedDrop = options?.dropConsumedDistro?.trim() || null
  let succeeded = false
  let resolvedDistro: string | null = null
  // Order shared reads by start so a late Settings reply cannot replace a newer menu login.
  const order = ++entry.startedOrder
  const sequence = entry.writeSequence
  const renameAtStart = entry.renameSequence
  entry.coalescingTick = true
  queueMicrotask(() => {
    entry.coalescingTick = false
  })
  const request = callAntigravityAccounts(owner, target, 'List', undefined, options)
    .then(
      (next) => {
        succeeded = true
        resolvedDistro =
          target.runtime === 'wsl'
            ? target.wslDistro?.trim() || next.resolvedWslDistro?.trim() || null
            : null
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
      // Exactly once per (effect, concrete distro): a starter flag is consumed only when
      // its read succeeded (the client invalidates then); an unconsumed starter flag
      // carries like a joiner's. Consumption is tracked by the distro this read actually
      // cleared, so it cannot discharge a queued rerun that resolves a different distro.
      const joinerInvalidate = entry.invalidateWslOnList
      const joinerPins = new Set(entry.invalidateWslDistrosOnList)
      const clearedPins =
        startedWithInvalidate && succeeded
          ? startedPins.size
            ? new Set(startedPins)
            : collectPinnedDistros(resolvedDistro, undefined)
          : new Set<string>()
      const clearedInvalidateDistro = [...clearedPins][0] ?? null
      const clearedDropDistro = startedWithDrop && succeeded ? resolvedDistro : null
      const rerunInvalidate = joinerInvalidate || (startedWithInvalidate && !succeeded)
      const rerunDrop = !rerunInvalidate && (entry.dropWslOnList || (startedWithDrop && !succeeded))
      const consumedPins = unionPinnedDistros(clearedPins, startedConsumedPins)
      const consumedDrop = clearedDropDistro ?? clearedInvalidateDistro ?? startedConsumedDrop
      const invalidateWsl =
        (joinerInvalidate || (startedWithInvalidate && !succeeded)) &&
        !(startedWithInvalidate && succeeded)
      const dropWsl =
        !invalidateWsl &&
        (entry.dropWslOnList || (startedWithDrop && !succeeded)) &&
        !(startedWithDrop && succeeded) &&
        !(startedWithInvalidate && succeeded)
      entry.rereadQueued = false
      entry.rereadQuiet = true
      entry.invalidateWslOnList = false
      entry.invalidateWslDistrosOnList.clear()
      entry.dropWslOnList = false
      if (rerun) {
        const rerunPins = unionPinnedDistros(
          joinerPins,
          startedWithInvalidate && !succeeded ? startedPins : []
        )
        void refreshAgyAccountList(owner, target, {
          quiet: nextQuiet,
          invalidateWslCache: rerunInvalidate,
          dropWslCache: rerunDrop,
          ...(rerunInvalidate && rerunPins.size > 0
            ? { invalidateWslDistros: [...rerunPins] }
            : {}),
          ...(consumedPins.size > 0 ? { invalidateConsumedDistros: [...consumedPins] } : {}),
          ...(consumedDrop ? { dropConsumedDistro: consumedDrop } : {})
        })
      } else {
        if (succeeded && owner.kind === 'local' && target.runtime === 'wsl') {
          const resolved =
            target.wslDistro?.trim() ||
            resolvedDistro ||
            entry.snapshot.state?.resolvedWslDistro?.trim() ||
            null
          // A joiner's concrete pins survive the starter's consumption when they name
          // distros the starter did not clear.
          const forceDistros =
            joinerInvalidate && joinerPins.size > 0
              ? pinnedDistrosExcept(joinerPins, clearedPins)
              : invalidateWsl && resolved
                ? [resolved]
                : []
          if (forceDistros.length > 0) {
            forceDistros.forEach((distro) => invalidateWslAntigravityOwnerUsage(distro))
          } else if (dropWsl && resolved) {
            invalidateWslAntigravityOwnerUsage(resolved, false)
          }
        }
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
  const carried = carriedJoinerOptions(entry)
  entry.writeSequence = ++entry.startedOrder
  entry.inFlight = null
  entry.rereadQueued = false
  entry.rereadQuiet = true
  entry.invalidateWslOnList = false
  entry.invalidateWslDistrosOnList.clear()
  entry.dropWslOnList = false
  commit(entry, { state: reconciled, error: null })
  if (overlapped && entry.fullListeners > 0) {
    void refreshAgyAccountList(owner, target, { quiet: true, ...carried })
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

/** The last committed full-list state for a key, without subscribing or fetching. */
export function readAgyListState(owner: RuntimeClientTarget, target: AntigravityAccountTarget) {
  return entries.get(agyAccountListKey(owner, target))?.snapshot.state ?? null
}
