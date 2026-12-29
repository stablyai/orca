import { useMemo, useSyncExternalStore } from 'react'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

const listeners = new Map<string, Set<() => void>>()
const unsaved = new Map<string, string | null>()

export type QuickCommandPin = {
  commandKey: string | null
  toggle: (commandKey: string) => void
}

// A group id can recur in another workspace or on another host.
export function quickCommandPinKey(
  hostId: ExecutionHostId,
  worktreeId: string,
  groupId: string
): string {
  return `orca.quickCommandPin:${JSON.stringify([hostId, worktreeId, groupId])}`
}

function readPin(key: string): string | null {
  if (unsaved.has(key)) {
    return unsaved.get(key) ?? null
  }
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

export function saveQuickCommandPin(key: string, commandKey: string | null): void {
  if (commandKey === null && readPin(key) === null) {
    return
  }
  try {
    if (commandKey === null) {
      window.localStorage.removeItem(key)
    } else {
      window.localStorage.setItem(key, commandKey)
    }
    unsaved.delete(key)
  } catch {
    // Keep the choice in this window when storage is unavailable.
    unsaved.set(key, commandKey)
  }
  listeners.get(key)?.forEach((update) => update())
}

export function useQuickCommandPin(key: string | null): QuickCommandPin | null {
  const source = useMemo(() => {
    let value = key ? readPin(key) : null
    return {
      read: () => value,
      subscribe(listener: () => void) {
        if (!key) {
          return subscribeToNothing()
        }
        const update = (): void => {
          value = readPin(key)
          listener()
        }
        const onStorage = (event: StorageEvent): void => {
          if (event.key === key || event.key === null) {
            update()
          }
        }
        const current = listeners.get(key) ?? new Set<() => void>()
        listeners.set(key, current)
        current.add(update)
        window.addEventListener('storage', onStorage)
        update()
        return () => {
          current.delete(update)
          if (current.size === 0) {
            listeners.delete(key)
          }
          window.removeEventListener('storage', onStorage)
        }
      }
    }
  }, [key])
  const commandKey = useSyncExternalStore(source.subscribe, source.read)
  return key
    ? {
        commandKey,
        toggle: (next) => saveQuickCommandPin(key, next === commandKey ? null : next)
      }
    : null
}
