import { useSyncExternalStore } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { persistMirrored } from '../storage/mirrored-storage-keys'

export const DUO_CHAT_EXPANDED_KEY = 'orca:duoChatExpanded'

// One device-wide choice. Expanded until the user collapses it.
let expanded = true
let revision = 0
let settledRevision = 0
// The latest toggle, until the shell echoes that value. persistMirrored resolves after the local
// write, so an older shell reply can still be in flight.
let pendingEcho: boolean | null = null
let writeChain: Promise<void> = Promise.resolve()
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

function publish(next: boolean): void {
  if (next === expanded) {
    return
  }
  expanded = next
  emit()
}

function fromStored(raw: string | null): boolean {
  return raw !== 'false'
}

async function reload(): Promise<void> {
  const loadRevision = revision
  await writeChain
  if (revision !== loadRevision) {
    return
  }
  let raw: string | null
  try {
    raw = await AsyncStorage.getItem(DUO_CHAT_EXPANDED_KEY)
  } catch {
    return
  }
  if (revision !== loadRevision) {
    return
  }
  settledRevision = loadRevision
  publish(fromStored(raw))
}

export function toggleDuoChatExpanded(): void {
  revision += 1
  publish(!expanded)
  pendingEcho = expanded
  const value = String(expanded)
  const written = revision
  writeChain = writeChain
    .then(() => persistMirrored(DUO_CHAT_EXPANDED_KEY, value))
    .catch((error: unknown) => {
      console.warn('Duo chat width could not be saved', error)
      if (revision === written) {
        pendingEcho = null
        settledRevision = written
      }
    })
}

/** A value already stored for another open chat. A toggle that has not landed yet wins. */
export function applyStoredDuoChatExpanded(raw: string | null): void {
  const next = fromStored(raw)
  if (pendingEcho !== null) {
    if (next !== pendingEcho) {
      return
    }
    pendingEcho = null
    settledRevision = revision
    return
  }
  if (revision !== settledRevision) {
    return
  }
  if (next === expanded) {
    return
  }
  revision += 1
  settledRevision = revision
  publish(next)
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

/** Whether chats run across the iPhone Duo's status column (true) or keep clear of it. */
export function useDuoChatExpanded(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => expanded,
    () => expanded
  )
}
