import { useSyncExternalStore } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  normalizeBotItemInitialScrollPosition,
  type BotItemInitialScrollPosition
} from '../../../../src/shared/bots/bot-item-scroll-position'
import { useShellStorage } from '../../platform/shell-storage/shell-storage'
import { persistMirrored } from '../../storage/mirrored-storage-keys'

// Per device, like desktop's setting: one phone can open after the last reply while desktop opens at the bottom.
export const BOT_ITEM_INITIAL_SCROLL_POSITION_KEY = 'orca:botItemInitialScrollPosition'

let current: BotItemInitialScrollPosition = normalizeBotItemInitialScrollPosition(undefined)
let revision = 0
let writeChain: Promise<void> = Promise.resolve()
const listeners = new Set<() => void>()

function publish(next: BotItemInitialScrollPosition): void {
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
    raw = await AsyncStorage.getItem(BOT_ITEM_INITIAL_SCROLL_POSITION_KEY)
  } catch {
    return
  }
  // A choice made while reading is newer than what storage held.
  if (revision === loadRevision) {
    publish(normalizeBotItemInitialScrollPosition(raw))
  }
}

// Read once at load so the first item page opened already uses the saved choice.
void reload()

export function setBotItemInitialScrollPosition(position: BotItemInitialScrollPosition): void {
  revision += 1
  publish(position)
  writeChain = writeChain
    .then(() => persistMirrored(BOT_ITEM_INITIAL_SCROLL_POSITION_KEY, position))
    .catch((error: unknown) =>
      console.warn('Bot item initial scroll position could not be saved', error)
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

const read = (): BotItemInitialScrollPosition => current

/** Where a bot item's Activity opens on this phone: at the bottom (default) or right after the owner's last reply. */
export function useBotItemInitialScrollPosition(): BotItemInitialScrollPosition {
  // A page reads the app's copy, which the app republishes when Settings changes it.
  const shellStorage = useShellStorage()
  const saved = useSyncExternalStore(subscribe, read, read)
  return shellStorage === null
    ? saved
    : normalizeBotItemInitialScrollPosition(shellStorage[BOT_ITEM_INITIAL_SCROLL_POSITION_KEY])
}
