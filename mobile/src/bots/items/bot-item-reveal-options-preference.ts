import { useSyncExternalStore } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useShellStorage } from '../../platform/shell-storage/shell-storage'
import { persistMirrored } from '../../storage/mirrored-storage-keys'

// Per device: keep quick-reply choices collapsed on a phone until the reader scrolls to the bottom.
export const BOT_ITEM_REVEAL_OPTIONS_AT_BOTTOM_KEY = 'orca:botItemRevealOptionsAtBottom'

export function normalizeBotItemRevealOptionsAtBottom(raw: unknown): boolean {
  return raw === 'true'
}

let current = false
let revision = 0
let writeChain: Promise<void> = Promise.resolve()
const listeners = new Set<() => void>()

function publish(next: boolean): void {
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
    raw = await AsyncStorage.getItem(BOT_ITEM_REVEAL_OPTIONS_AT_BOTTOM_KEY)
  } catch {
    return
  }
  // A toggle made while reading is newer than what storage held.
  if (revision === loadRevision) {
    publish(normalizeBotItemRevealOptionsAtBottom(raw))
  }
}

// Read once at load so the first item page opened already uses the saved choice.
void reload()

export function setBotItemRevealOptionsAtBottom(enabled: boolean): void {
  revision += 1
  publish(enabled)
  writeChain = writeChain
    .then(() => persistMirrored(BOT_ITEM_REVEAL_OPTIONS_AT_BOTTOM_KEY, String(enabled)))
    .catch((error: unknown) =>
      console.warn('Bot item quick-reply reveal preference could not be saved', error)
    )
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

const read = (): boolean => current

/** Whether a bot item's quick-reply choices stay collapsed until the reader reaches the bottom. */
export function useBotItemRevealOptionsAtBottom(): boolean {
  // A page reads the app's copy, which the app republishes when Settings changes it.
  const shellStorage = useShellStorage()
  const saved = useSyncExternalStore(subscribe, read, read)
  return shellStorage === null
    ? saved
    : normalizeBotItemRevealOptionsAtBottom(shellStorage[BOT_ITEM_REVEAL_OPTIONS_AT_BOTTOM_KEY])
}
