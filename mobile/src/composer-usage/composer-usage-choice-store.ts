import { useEffect, useSyncExternalStore } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useShellStorage } from '../platform/shell-storage/shell-storage'
import {
  persistMirrored,
  persistMirroredReadBack,
  subscribeMirroredKey
} from '../storage/mirrored-storage-keys'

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
  // Local persists still queued or in flight. A page write during one has to be what storage keeps.
  let localWrites = 0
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

  // Native rail and chats live outside the page. Page writes must update local state too.
  subscribeMirroredKey(key, (raw, source) => {
    if (source !== 'page') {
      return
    }
    heldLocal = null
    revision += 1
    const pageRevision = revision
    publish(normalize(raw))
    if (localWrites === 0) {
      return
    }
    // The page write is already in storage. Put it back if a local persist races over it.
    writeChain = writeChain.then(async () => {
      if (revision !== pageRevision) {
        return
      }
      try {
        await persistMirrored(key, raw)
      } catch (error: unknown) {
        console.warn(`${name} could not keep the page value`, error)
      }
    })
  })

  return {
    set: (next) => {
      heldLocal = next
      revision += 1
      const writeRevision = revision
      publish(next)
      localWrites += 1
      writeChain = writeChain.then(async () => {
        try {
          if (revision !== writeRevision) {
            return
          }
          const stored = await persistMirroredReadBack(key, next)
          if (revision !== writeRevision) {
            return
          }
          const persisted = normalize(stored)
          if (persisted !== next) {
            heldLocal = null
            publish(persisted)
          }
        } catch (error: unknown) {
          console.warn(`${name} could not be saved`, error)
        } finally {
          localWrites -= 1
        }
      })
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
      // Native storage has no shell echo, so a failed write must be able to fall back to the reloaded snapshot.
      if (shellStorage === null) {
        return saved
      }
      if (heldLocal !== null) {
        return heldLocal
      }
      return normalize(shellRaw)
    }
  }
}
