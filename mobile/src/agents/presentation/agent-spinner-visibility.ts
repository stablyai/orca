import { createContext, useCallback, useContext, useState, useSyncExternalStore } from 'react'

/** Gates continuous spinner loops inside hidden tabs or unfocused screens; true by default. */
export const AgentSpinnerActiveContext = createContext(true)

export type AgentRowVisibilityStore = {
  isVisible: (key: string) => boolean
  subscribe: (key: string, listener: () => void) => () => void
  setVisible: (visible: ReadonlySet<string>) => void
}

/** Tracks onscreen list row keys and notifies only rows whose visibility actually flipped. */
export function createAgentRowVisibilityStore(): AgentRowVisibilityStore {
  let visible: Set<string> | null = null
  const listeners = new Map<string, Set<() => void>>()
  const notify = (key: string) => {
    const set = listeners.get(key)
    if (set) {
      for (const fn of Array.from(set)) {
        fn()
      }
    }
  }
  return {
    isVisible: (key) => visible === null || visible.has(key),
    subscribe: (key, listener) => {
      const set = listeners.get(key) ?? new Set<() => void>()
      set.add(listener)
      listeners.set(key, set)
      return () => {
        set.delete(listener)
        if (set.size === 0) {
          listeners.delete(key)
        }
      }
    },
    setVisible: (next) => {
      const prev = visible
      if (prev === null) {
        visible = new Set(next)
        for (const key of Array.from(listeners.keys())) {
          if (!visible.has(key)) {
            notify(key)
          }
        }
        return
      }
      const changed: string[] = []
      for (const key of prev) {
        if (!next.has(key)) {
          changed.push(key)
        }
      }
      for (const key of next) {
        if (!prev.has(key)) {
          changed.push(key)
        }
      }
      if (changed.length === 0) {
        return
      }
      visible = new Set(next)
      changed.forEach(notify)
    }
  }
}

export const AgentRowVisibilityContext = createContext<AgentRowVisibilityStore | null>(null)
const NOOP_UNSUBSCRIBE = () => {}
// FlatList rejects runtime changes to viewabilityConfig, so keep it module-scoped.
const VIEWABILITY_CONFIG = { itemVisiblePercentThreshold: 1, minimumViewTime: 0 } as const

export const useAgentSpinnerActive = (): boolean => useContext(AgentSpinnerActiveContext)

export function useAgentRowVisible(visibilityKey: string | undefined): boolean {
  const store = useContext(AgentRowVisibilityContext)
  const subscribe = useCallback(
    (fn: () => void) =>
      store && visibilityKey !== undefined ? store.subscribe(visibilityKey, fn) : NOOP_UNSUBSCRIBE,
    [store, visibilityKey]
  )
  const getSnapshot = useCallback(
    () => (store && visibilityKey !== undefined ? store.isVisible(visibilityKey) : true),
    [store, visibilityKey]
  )
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** Wires FlatList viewability into an AgentRowVisibilityStore when enabled; disabled leaves rows untracked. */
export function useAgentListViewability(enabled: boolean) {
  const [store] = useState(createAgentRowVisibilityStore)
  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: { key: string; isViewable: boolean }[] }) => {
      const next = new Set<string>()
      for (const token of viewableItems) {
        if (token.isViewable && token.key) {
          next.add(token.key)
        }
      }
      store.setVisible(next)
    },
    [store]
  )
  return enabled
    ? { store, listProps: { viewabilityConfig: VIEWABILITY_CONFIG, onViewableItemsChanged } }
    : { store: null, listProps: {} }
}
