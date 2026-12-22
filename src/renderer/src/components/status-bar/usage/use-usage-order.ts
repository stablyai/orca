import { useSyncExternalStore } from 'react'

const key = 'orca.statusBar.usageOrder'
const listeners = new Set<() => void>()

function readOrder(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

let order = readOrder()

function onStorage(event: StorageEvent): void {
  if (event.key === key || event.key === null) {
    order = readOrder()
    listeners.forEach((listener) => listener())
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    window.addEventListener('storage', onStorage)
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

export function saveUsageOrder(next: string[]): void {
  order = next
  try {
    if (next.length) {
      localStorage.setItem(key, JSON.stringify(next))
    } else {
      localStorage.removeItem(key)
    }
  } catch {
    // Keep the order for this session when storage is unavailable.
  }
  listeners.forEach((listener) => listener())
}
