import { useSyncExternalStore } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useShellStorage } from '../platform/shell-storage/shell-storage'
import { persistMirrored } from './mirrored-storage-keys'

type StoredPreferenceOptions<T> = {
  key: string
  initial: T
  /** Receives null or undefined when nothing is saved. */
  decode: (raw: string | null | undefined) => T
  encode: (value: T) => string
  saveFailedMessage: string
}

/** A per-device choice shared by every reader. A failed save is logged and the choice stays on screen. */
export function createStoredPreference<T extends string | boolean>({
  key,
  initial,
  decode,
  encode,
  saveFailedMessage
}: StoredPreferenceOptions<T>) {
  let current = initial
  let revision = 0
  let writeChain: Promise<void> = Promise.resolve()
  const listeners = new Set<() => void>()

  function publish(next: T): void {
    if (next === current) {
      return
    }
    current = next
    for (const listener of listeners) {
      listener()
    }
  }

  async function reload(): Promise<void> {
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
      publish(decode(raw))
    }
  }

  function setValue(next: T): void {
    revision += 1
    publish(next)
    writeChain = writeChain
      .then(() => persistMirrored(key, encode(next)))
      .catch((error: unknown) => console.warn(saveFailedMessage, error))
  }

  // Re-read when the first reader mounts, so a screen opened after Settings shows the saved choice.
  function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    if (listeners.size === 1) {
      void reload()
    }
    return () => {
      listeners.delete(listener)
    }
  }

  const read = (): T => current

  function useValue(): T {
    // A page reads the app's copy, which the app republishes when Settings changes it.
    const shellStorage = useShellStorage()
    const saved = useSyncExternalStore(subscribe, read, read)
    return shellStorage === null ? saved : decode(shellStorage[key])
  }

  // Read once at load so the first native screen already uses the saved choice.
  void reload()

  return { useValue, setValue }
}
