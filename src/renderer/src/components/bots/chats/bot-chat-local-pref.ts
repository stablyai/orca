// One localStorage value shared by every reader in this window and kept in step with other windows.
export type BotChatLocalPref<T> = {
  subscribe: (listener: () => void) => () => void
  current: () => T
  /** Storage now, falling back to the last value read when storage can't be read. */
  fresh: () => T
  /** False when storage refused it; nothing is published then. */
  write: (next: T) => boolean
}

export function createBotChatLocalPref<T>(
  key: string,
  parse: (stored: unknown) => T,
  same: (a: T, b: T) => boolean
): BotChatLocalPref<T> {
  let value: T | null = null
  const listeners = new Set<() => void>()
  const empty = parse(undefined)

  /** Null only when storage itself can't be read. Malformed data fails open. */
  function readStorage(): T | null {
    let raw: string | null
    try {
      raw = window.localStorage.getItem(key)
    } catch {
      return null
    }
    if (raw === null) {
      return empty
    }
    try {
      return parse(JSON.parse(raw))
    } catch {
      return empty
    }
  }

  function current(): T {
    value ??= readStorage() ?? empty
    return value
  }

  function publish(next: T): void {
    if (same(current(), next)) {
      return
    }
    value = next
    listeners.forEach((listener) => listener())
  }

  function onStorage(event: StorageEvent): void {
    if (event.key !== key && event.key !== null) {
      return
    }
    const stored = readStorage()
    if (stored !== null) {
      publish(stored)
    }
  }

  return {
    current,
    fresh: () => readStorage() ?? current(),
    subscribe(listener) {
      listeners.add(listener)
      if (listeners.size === 1) {
        window.addEventListener('storage', onStorage)
        const stored = readStorage()
        if (stored !== null) {
          publish(stored)
        }
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          window.removeEventListener('storage', onStorage)
          value = null
        }
      }
    },
    write(next) {
      // A failed write is not shown as saved: the next write builds on storage, which would drop it.
      try {
        window.localStorage.setItem(key, JSON.stringify(next))
      } catch (error) {
        console.error(`Failed to save ${key}:`, error)
        return false
      }
      publish(next)
      return true
    }
  }
}
