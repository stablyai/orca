import { useSyncExternalStore } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useShellStorage } from '../platform/shell-storage/shell-storage'
import { persistMirrored } from '../storage/mirrored-storage-keys'

export type ComposerUsageChoiceStore<T extends string> = {
  set: (next: T) => void
  use: () => T
}

/** One device-wide composer meter choice, persisted under `key` and shared by every reader. */
export function createComposerUsageChoiceStore<T extends string>(
  key: string,
  normalize: (raw: string | null | undefined) => T,
  name: string
): ComposerUsageChoiceStore<T> {
  let current: T = normalize(undefined)
  let revision = 0
  let writeChain: Promise<void> = Promise.resolve()
  // A page write the shell has not echoed. shellAtWrite is the shell value seen when it was set.
  let intent: T | null = null
  let shellAtWrite: string | null | undefined
  const listeners = new Set<() => void>()

  const publish = (next: T): void => {
    if (next === current) {
      return
    }
    current = next
    for (const listener of listeners) {
      listener()
    }
  }

  const reload = async (): Promise<void> => {
    const loadRevision = revision
    await writeChain
    let raw: string | null
    try {
      raw = await AsyncStorage.getItem(key)
    } catch {
      return
    }
    // A choice made while reading is newer than what storage held.
    if (revision === loadRevision) {
      publish(normalize(raw))
    }
  }

  // Re-read when the first reader mounts: the page's storage arrives with each init, after module load.
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    if (listeners.size === 1) {
      void reload()
    }
    return () => {
      listeners.delete(listener)
    }
  }

  const read = (): T => current

  return {
    set: (next) => {
      revision += 1
      intent = next
      shellAtWrite = undefined
      publish(next)
      writeChain = writeChain
        .then(() => persistMirrored(key, next))
        .catch((error: unknown) => console.warn(`${name} could not be saved`, error))
    },
    use: () => {
      // A page reads the shell's copy. Settings republishes these keys into an open chat.
      // Until that echo, the local write wins. A later shell value that is not this write is settings.
      const shellStorage = useShellStorage()
      const saved = useSyncExternalStore(subscribe, read, read)
      if (shellStorage === null) {
        return saved
      }
      const raw = shellStorage[key]
      const fromShell = normalize(raw)
      if (intent !== null) {
        if (shellAtWrite === undefined) {
          shellAtWrite = raw ?? null
        }
        if (fromShell === intent || (raw ?? null) !== shellAtWrite) {
          intent = null
          return fromShell
        }
        return intent
      }
      return fromShell
    }
  }
}
