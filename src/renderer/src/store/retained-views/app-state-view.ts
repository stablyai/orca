import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from 'react'
import type { StoreApi } from 'zustand'
import { useAppStore } from '../index'
import type { AppState } from '../types'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

export type AppStateView = Pick<StoreApi<AppState>, 'getState' | 'getInitialState' | 'subscribe'>
// Null defers the default store read until render, including shared hooks imported by the store.
export const AppStateViewContext = createContext<AppStateView | null>(null)

// Module-level helper avoids V8 chaining the frozen getter's Context to render-scope closures.
function constantSnapshot<T>(snapshot: T): () => T {
  return () => snapshot
}

/** Non-subscribing view identity that lets retained hooks freeze only their own selected values without pinning AppState. */
export function createPausedAppStateView(): AppStateView {
  return {
    getState: () => useAppStore.getState(),
    getInitialState: () => useAppStore.getInitialState(),
    subscribe: subscribeToNothing
  }
}

/** A retained surface can supply an immutable view without changing command ownership. */
export function useAppStateView(): AppStateView {
  return useContext(AppStateViewContext) ?? useAppStore
}

function useExternalStoreForView<T>(
  store: AppStateView,
  subscribe: (listener: () => void) => () => void,
  getSnapshot: () => T,
  getServerSnapshot: () => T
): T {
  const active = store === useAppStore
  const frozen = useMemo(
    () => (active ? null : constantSnapshot(getSnapshot())),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- The retained store identity owns the frozen snapshot.
    [store]
  )
  return useSyncExternalStore(
    active ? subscribe : subscribeToNothing,
    frozen ?? getSnapshot,
    frozen ?? getServerSnapshot
  )
}

export function useAppStateValue<T>(selector: (state: AppState) => T): T {
  const view = useAppStateView()
  const getSnapshot = useCallback(() => selector(view.getState()), [view, selector])
  return useExternalStoreForView(view, view.subscribe, getSnapshot, getSnapshot)
}

export function useAppStateViewActive(): boolean {
  return useAppStateView() === useAppStore
}

/** View leases stop with the retained app snapshot; operation-owned observers stay live. */
export function useAppViewExternalStore<T>(
  subscribe: (listener: () => void) => () => void,
  getSnapshot: () => T,
  getServerSnapshot: () => T = getSnapshot
): T {
  return useExternalStoreForView(useAppStateView(), subscribe, getSnapshot, getServerSnapshot)
}
