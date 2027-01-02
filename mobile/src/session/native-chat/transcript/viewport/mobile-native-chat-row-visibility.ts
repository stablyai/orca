import { createContext, useCallback, useContext, useSyncExternalStore } from 'react'

export type MobileNativeChatRowVisibilityStore = {
  isVisible: (rowId: string) => boolean
  subscribe: (rowId: string, listener: () => void) => () => void
  setVisible: (visible: ReadonlySet<string>) => void
}

/** Tracks onscreen transcript row keys and notifies only rows whose visibility actually flipped. */
export function createMobileNativeChatRowVisibilityStore(): MobileNativeChatRowVisibilityStore {
  let visible = new Set<string>()
  const listeners = new Map<string, Set<() => void>>()

  return {
    isVisible: (rowId) => visible.has(rowId),
    subscribe: (rowId, listener) => {
      let rowListeners = listeners.get(rowId)
      if (!rowListeners) {
        rowListeners = new Set()
        listeners.set(rowId, rowListeners)
      }
      rowListeners.add(listener)
      return () => {
        rowListeners.delete(listener)
        if (rowListeners.size === 0) {
          listeners.delete(rowId)
        }
      }
    },
    setVisible: (next) => {
      const changed: string[] = []
      for (const key of visible) {
        if (!next.has(key)) {
          changed.push(key)
        }
      }
      for (const key of next) {
        if (!visible.has(key)) {
          changed.push(key)
        }
      }
      if (changed.length === 0) {
        return
      }
      visible = new Set(next)
      for (const key of changed) {
        const rowListeners = listeners.get(key)
        if (rowListeners) {
          for (const listener of Array.from(rowListeners)) {
            listener()
          }
        }
      }
    }
  }
}

export const MobileNativeChatRowVisibilityContext =
  createContext<MobileNativeChatRowVisibilityStore | null>(null)

/** Without the rows the other one adds ahead of the screen. */
export const MobileNativeChatRowOnScreenContext =
  createContext<MobileNativeChatRowVisibilityStore | null>(null)

const NOOP_UNSUBSCRIBE = () => {}

/** Whether `rowId` is onscreen in its transcript list; true when untracked or `rowId` is null. */
export function useMobileNativeChatRowVisible(
  rowId: string | null,
  rows = MobileNativeChatRowVisibilityContext
): boolean {
  const store = useContext(rows)
  const subscribe = useCallback(
    (listener: () => void) =>
      store && rowId !== null ? store.subscribe(rowId, listener) : NOOP_UNSUBSCRIBE,
    [store, rowId]
  )
  const getSnapshot = useCallback(
    () => (store && rowId !== null ? store.isVisible(rowId) : true),
    [store, rowId]
  )
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
