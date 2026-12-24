import { useEffect, useSyncExternalStore } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useShellStorage } from '../platform/shell-storage/shell-storage'
import { persistMirrored, subscribeMirroredKey } from '../storage/mirrored-storage-keys'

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
  // The shell copy lags a page write. Hold the accepted value until that copy echoes it.
  let heldLocal: T | null = null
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

  // Native rail and chats live outside the page. A page write is noted here as `page`.
  subscribeMirroredKey(key, (raw, source) => {
    if (source !== 'page') {
      return
    }
    heldLocal = null
    revision += 1
    publish(normalize(raw))
  })

  return {
    set: (next) => {
      heldLocal = next
      revision += 1
      publish(next)
      writeChain = writeChain
        .then(() => persistMirrored(key, next))
        .catch((error: unknown) => console.warn(`${name} could not be saved`, error))
    },
    use: () => {
      // A page reads the shell's copy. Settings republishes these keys into an open chat.
      const shellStorage = useShellStorage()
      const saved = useSyncExternalStore(subscribe, read, read)
      const shellRaw = shellStorage?.[key]
      useEffect(() => {
        if (shellStorage !== null && heldLocal !== null && normalize(shellRaw) === heldLocal) {
          heldLocal = null
        }
      }, [shellRaw, shellStorage])
      if (shellStorage === null || heldLocal !== null) {
        return heldLocal ?? saved
      }
      // The shell object can arrive before this key. A missing key is not the default choice.
      if (!Object.hasOwn(shellStorage, key)) {
        return saved
      }
      return normalize(shellRaw)
    }
  }
}
