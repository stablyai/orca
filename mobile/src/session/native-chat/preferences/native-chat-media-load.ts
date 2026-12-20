import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect, useSyncExternalStore } from 'react'
import { useShellStorage } from '../../../platform/shell-storage/shell-storage'
import { persistMirrored } from '../../../storage/mirrored-storage-keys'

export const NATIVE_CHAT_MEDIA_LOAD_KEY = 'orca:nativeChatMediaLoad'

/** When a chat's video or audio file starts loading: at a tap, or as its message draws. */
export type NativeChatMediaLoad = 'tap' | 'auto'

let current: NativeChatMediaLoad = 'tap'
// A change made while a read is in flight wins over that older read.
let changeCount = 0
let writes: Promise<void> = Promise.resolve()
const listeners = new Set<() => void>()

function adopt(next: NativeChatMediaLoad): void {
  if (next === current) {
    return
  }
  current = next
  for (const listener of listeners) {
    listener()
  }
}

async function reload(): Promise<void> {
  const readAt = changeCount
  await writes
  const raw = await AsyncStorage.getItem(NATIVE_CHAT_MEDIA_LOAD_KEY).catch(() => undefined)
  if (raw !== undefined && changeCount === readAt) {
    adopt(raw === 'auto' ? 'auto' : 'tap')
  }
}

export function saveNativeChatMediaLoad(next: NativeChatMediaLoad): Promise<void> {
  changeCount += 1
  const change = changeCount
  adopt(next)
  writes = writes
    .then(() => persistMirrored(NATIVE_CHAT_MEDIA_LOAD_KEY, next))
    .catch(() => {
      // A failed save shows what storage still holds, unless a newer change is on its way.
      if (changeCount === change) {
        void reload()
      }
    })
  return writes
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Rereads storage on mount, and in a page each time the app republishes it. */
export function useNativeChatMediaLoad(): NativeChatMediaLoad {
  const shellStorage = useShellStorage()
  useEffect(() => void reload(), [shellStorage])
  return useSyncExternalStore(subscribe, () => current)
}
