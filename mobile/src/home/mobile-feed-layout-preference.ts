import AsyncStorage from '@react-native-async-storage/async-storage'
import { useSyncExternalStore } from 'react'

export type MobileFeedLayout = 'standard' | 'simple'

const STORAGE_KEY = 'orca:mobileFeedLayout'
let current: MobileFeedLayout = 'standard'
let revision = 0
let writeChain: Promise<void> = Promise.resolve()
const listeners = new Set<() => void>()

function publish(next: MobileFeedLayout): void {
  if (current === next) {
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
  try {
    const saved = await AsyncStorage.getItem(STORAGE_KEY)
    if (loadRevision === revision) {
      publish(saved === 'simple' ? 'simple' : 'standard')
    }
  } catch {
    // Keep the current layout if device storage is temporarily unavailable.
  }
}

export function setMobileFeedLayout(next: MobileFeedLayout): void {
  revision += 1
  publish(next)
  writeChain = writeChain
    .then(() => AsyncStorage.setItem(STORAGE_KEY, next))
    .catch((error: unknown) => console.warn('Feed layout could not be saved', error))
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    void reload()
  }
  return () => {
    listeners.delete(listener)
  }
}

const read = (): MobileFeedLayout => current

export function useMobileFeedLayout(): MobileFeedLayout {
  return useSyncExternalStore(subscribe, read, read)
}
