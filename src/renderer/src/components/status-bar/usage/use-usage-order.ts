import { useSyncExternalStore } from 'react'

const key = 'orca.statusBar.usageOrder'
const listeners = new Set<() => void>()

let order: string[] = []
let persisted: string | null = null

function parseOrder(raw: string | null): string[] {
  try {
    const value: unknown = JSON.parse(raw ?? '[]')
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

function refreshOrder(): void {
  try {
    const raw = localStorage.getItem(key)
    // An unchanged stored value must not undo a session-only edit after a failed write.
    if (raw === persisted) {
      return
    }
    order = parseOrder(raw)
    persisted = raw
  } catch {
    // Keep the current order when storage is unavailable.
  }
}

refreshOrder()

function onStorage(event: StorageEvent): void {
  if (event.key === key || event.key === null) {
    refreshOrder()
    listeners.forEach((listener) => listener())
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    window.addEventListener('storage', onStorage)
    refreshOrder()
  }
  return () => {
    listeners.delete(listener)
    if (!listeners.size) {
      window.removeEventListener('storage', onStorage)
    }
  }
}

export function useUsageOrder(): readonly string[] {
  return useSyncExternalStore(subscribe, () => order)
}

export function moveUsageProviderFirst(provider: string, visibleByUsage: readonly string[]): void {
  // Another window may have saved or reset the order before its storage event arrives.
  refreshOrder()
  saveUsageOrder([...new Set([provider, ...order, ...visibleByUsage])])
}

export function resetUsageOrder(): void {
  // A delayed storage event must not undo the session reset if removal fails.
  refreshOrder()
  saveUsageOrder([])
}

function saveUsageOrder(next: string[]): void {
  order = next
  try {
    if (next.length) {
      const raw = JSON.stringify(next)
      localStorage.setItem(key, raw)
      persisted = raw
    } else {
      localStorage.removeItem(key)
      persisted = null
    }
  } catch {
    // Keep the order for this session when storage is unavailable.
  }
  listeners.forEach((listener) => listener())
}
