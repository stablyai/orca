import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import type {
  AntigravityAccountState,
  AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useAgyLoginChange } from '@/components/settings/accounts/providers/use-agy-login-change'
import { resolveAccountIds, useAgyMenuList } from './use-reduced-agy-account-list'
import { reconcileRenames } from './agy-account-list-renames'
import {
  agyAccountListKey,
  applyAgyAccountList,
  getAgyAccountListEntry,
  getOrCreateEntry,
  pruneIfUnused,
  refreshAgyAccountList,
  type AgyAccountIdFallback,
  type AgyAccountListSnapshot,
  type AgyAccountListSequence,
  type RefreshAgyAccountListOptions
} from './agy-account-list-store'

const EMPTY_SNAPSHOT: AgyAccountListSnapshot = { state: null, error: null }
const noop = (): void => {}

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
    (): AgyAccountListSnapshot => getAgyAccountListEntry(key)?.snapshot ?? EMPTY_SNAPSHOT,
    [key]
  )
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const captureSequence = useCallback((): AgyAccountListSequence => {
    const current = getAgyAccountListEntry(key)
    return {
      write: current?.writeSequence ?? 0,
      rename: current?.renameSequence ?? 0,
      started: current?.startedOrder ?? 0
    }
  }, [key])
  const reduced = useAgyMenuList(stableOwner, stableTarget, usageMenu && follow, captureSequence)
  const entry = getAgyAccountListEntry(key)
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
  return { ...snapshot, state, ...ids, shown, refresh, apply, captureSequence }
}
