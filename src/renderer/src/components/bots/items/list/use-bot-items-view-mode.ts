import { useSyncExternalStore } from 'react'

export type BotItemsViewMode = 'list' | 'board'

const unsaved = new Map<string, BotItemsViewMode>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  window.addEventListener('storage', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', listener)
  }
}

function read(key: string): BotItemsViewMode {
  try {
    return (unsaved.get(key) ?? window.localStorage.getItem(key)) === 'board' ? 'board' : 'list'
  } catch {
    return 'list'
  }
}

export function useBotItemsViewMode(id: string) {
  const key = `orca.bots.itemsViewMode:${id}`
  const mode = useSyncExternalStore(subscribe, () => read(key))
  const setMode = (next: BotItemsViewMode): void => {
    try {
      window.localStorage.setItem(key, next)
      unsaved.delete(key)
    } catch {
      unsaved.set(key, next)
    }
    listeners.forEach((listener) => listener())
  }
  return { mode, setMode }
}
