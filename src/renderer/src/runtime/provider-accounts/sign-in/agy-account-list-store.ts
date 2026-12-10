import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import type {
  AntigravityAccountState,
  AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useAgyLoginChange } from '@/components/settings/accounts/providers/use-agy-login-change'
import { callAntigravityAccounts } from './runtime-antigravity-accounts-client'

export type AgyAccountListSnapshot = {
  state: AntigravityAccountState | null
  error: string | null
}

export type AgyAccountIdFallback = {
  liveAccountId?: string | null
  activeAccountId?: string | null
  selectedAccountId?: string | null
}

type Entry = {
  snapshot: AgyAccountListSnapshot
  listeners: Set<() => void>
  writeSequence: number
  inFlight: Promise<AntigravityAccountState | null> | null
}

const EMPTY_SNAPSHOT: AgyAccountListSnapshot = { state: null, error: null }
const entries = new Map<string, Entry>()
const noop = (): void => {}

export function agyAccountListKey(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget
): string {
  const ownerKey = owner.kind === 'local' ? 'local' : `env:${owner.environmentId}`
  const targetKey = target.runtime === 'wsl' ? `wsl:${target.wslDistro ?? ''}` : 'host'
  return `${ownerKey}|${targetKey}`
}

function getOrCreateEntry(key: string): Entry {
  let entry = entries.get(key)
  if (!entry) {
    entry = { snapshot: EMPTY_SNAPSHOT, listeners: new Set(), writeSequence: 0, inFlight: null }
    entries.set(key, entry)
  }
  return entry
}

function commit(entry: Entry, next: AgyAccountListSnapshot): void {
  if (entry.snapshot.state === next.state && entry.snapshot.error === next.error) {
    return
  }
  entry.snapshot = next
  for (const listener of entry.listeners) {
    listener()
  }
}

export function refreshAgyAccountList(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget
): Promise<AntigravityAccountState | null> {
  const entry = getOrCreateEntry(agyAccountListKey(owner, target))
  if (entry.inFlight) {
    return entry.inFlight
  }
  const sequence = entry.writeSequence
  const request = callAntigravityAccounts(owner, target, 'List')
    .then(
      (next) => {
        if (entry.writeSequence === sequence) {
          entry.writeSequence += 1
          commit(entry, { state: next, error: null })
        }
        return entry.snapshot.state
      },
      (cause: unknown) => {
        if (entry.writeSequence === sequence) {
          const message =
            cause instanceof Error ? cause.message : 'Antigravity accounts could not be loaded.'
          commit(entry, { state: entry.snapshot.state, error: message })
        }
        return null
      }
    )
    .finally(() => {
      if (entry.inFlight === request) {
        entry.inFlight = null
      }
    })
  entry.inFlight = request
  return request
}

export function applyAgyAccountList(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  state: AntigravityAccountState
): void {
  const entry = getOrCreateEntry(agyAccountListKey(owner, target))
  entry.writeSequence += 1
  entry.inFlight = null
  commit(entry, { state, error: null })
}

export function updateAgyAccountList(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  updater: (current: AntigravityAccountState) => AntigravityAccountState
): void {
  const entry = getOrCreateEntry(agyAccountListKey(owner, target))
  entry.writeSequence += 1
  entry.inFlight = null
  if (!entry.snapshot.state) {
    return
  }
  commit(entry, { state: updater(entry.snapshot.state), error: null })
}

function resolveAccountIds(
  state: AntigravityAccountState | null,
  fallback?: AgyAccountIdFallback
): { activeAccountId: string | null; selectedAccountId: string | null } {
  if (!state) {
    return {
      activeAccountId: fallback?.activeAccountId ?? fallback?.liveAccountId ?? null,
      selectedAccountId: fallback?.selectedAccountId ?? fallback?.liveAccountId ?? null
    }
  }
  if (state.currentAccount?.unread === true) {
    return {
      activeAccountId:
        state.activeAccountId ?? fallback?.liveAccountId ?? fallback?.activeAccountId ?? null,
      selectedAccountId:
        state.selectedAccountId ?? fallback?.liveAccountId ?? fallback?.selectedAccountId ?? null
    }
  }
  return {
    activeAccountId: state.activeAccountId,
    selectedAccountId: state.selectedAccountId
  }
}

export function useAgyAccountList(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  {
    follow,
    onLoginChange,
    fallback
  }: {
    follow: boolean
    onLoginChange?: () => void
    fallback?: AgyAccountIdFallback
  }
) {
  const ownerKind = owner.kind
  const environmentId = owner.kind === 'environment' ? owner.environmentId : null
  const targetRuntime = target.runtime
  const targetWslDistro = target.wslDistro ?? null

  const stableOwner = useMemo<RuntimeClientTarget>(
    () =>
      ownerKind === 'environment' && environmentId
        ? { kind: 'environment', environmentId }
        : { kind: 'local' },
    [ownerKind, environmentId]
  )
  const stableTarget = useMemo<AntigravityAccountTarget>(
    () =>
      targetRuntime === 'wsl'
        ? { runtime: 'wsl', wslDistro: targetWslDistro }
        : { runtime: 'host' },
    [targetRuntime, targetWslDistro]
  )
  const key = agyAccountListKey(stableOwner, stableTarget)

  const subscribe = useCallback(
    (listener: () => void) => {
      const entry = getOrCreateEntry(key)
      entry.listeners.add(listener)
      return () => {
        entry.listeners.delete(listener)
      }
    },
    [key]
  )
  const getSnapshot = useCallback(
    (): AgyAccountListSnapshot => entries.get(key)?.snapshot ?? EMPTY_SNAPSHOT,
    [key]
  )
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  const refresh = useCallback(
    () => refreshAgyAccountList(stableOwner, stableTarget),
    [stableOwner, stableTarget]
  )
  const apply = useCallback(
    (next: AntigravityAccountState) => applyAgyAccountList(stableOwner, stableTarget, next),
    [stableOwner, stableTarget]
  )

  useEffect(() => {
    if (follow) {
      void refresh()
    }
  }, [follow, refresh])

  const shown = useAgyLoginChange(
    stableOwner,
    follow && targetRuntime === 'host',
    snapshot.state,
    () => void refresh(),
    onLoginChange ?? noop
  )

  const { activeAccountId, selectedAccountId } = resolveAccountIds(snapshot.state, fallback)
  return {
    state: snapshot.state,
    error: snapshot.error,
    activeAccountId,
    selectedAccountId,
    shown,
    refresh,
    apply
  }
}
