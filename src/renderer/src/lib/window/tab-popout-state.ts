import { useSyncExternalStore } from 'react'

const poppedOut = new Set<string>()
const listeners = new Set<() => void>()
let initialized = false

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function markTabPoppedOut(tabId: string): void {
  if (!tabId || poppedOut.has(tabId)) {
    return
  }
  poppedOut.add(tabId)
  emit()
}

export function markTabDocked(tabId: string): void {
  if (!poppedOut.delete(tabId)) {
    return
  }
  emit()
}

function ensureInitialized(): void {
  if (initialized || typeof window === 'undefined' || !window.api?.tabPopout) {
    return
  }
  initialized = true
  window.api.tabPopout.onOpened?.((tabId) => markTabPoppedOut(tabId))
  window.api.tabPopout.onDocked((tabId) => markTabDocked(tabId))
  void window.api.tabPopout
    .list()
    .then((ids) => {
      let changed = false
      for (const id of ids) {
        if (!poppedOut.has(id)) {
          poppedOut.add(id)
          changed = true
        }
      }
      if (changed) {
        emit()
      }
    })
    .catch(() => {})
}

function subscribe(listener: () => void): () => void {
  ensureInitialized()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useIsTabPoppedOut(tabId: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => poppedOut.has(tabId),
    () => false
  )
}
