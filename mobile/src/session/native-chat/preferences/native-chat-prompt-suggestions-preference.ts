import { useSyncExternalStore } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useShellStorage } from '../../../platform/shell-storage/shell-storage'
import { persistMirrored } from '../../../storage/mirrored-storage-keys'

// Per device, like desktop's setting: interest is the reader's, so one phone can hide them alone.
export const NATIVE_CHAT_PROMPT_SUGGESTIONS_KEY = 'orca:nativeChatPromptSuggestions'

// On unless turned off, matching desktop and Claude Code.
function parseShown(raw: string | null | undefined): boolean {
  return raw !== 'off'
}

// Unknown until storage is read, and off meanwhile: a phone that turned them off must not ask first.
let current: boolean | null = null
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
  // A failed read stays unknown, so off.
  const raw = await AsyncStorage.getItem(NATIVE_CHAT_PROMPT_SUGGESTIONS_KEY).catch(() => undefined)
  // A choice made while reading is newer than what storage held.
  if (raw !== undefined && revision === loadRevision) {
    publish(parseShown(raw))
  }
}

void reload()

export function setNativeChatPromptSuggestionsShown(shown: boolean): void {
  revision += 1
  publish(shown)
  writeChain = writeChain
    .then(() => persistMirrored(NATIVE_CHAT_PROMPT_SUGGESTIONS_KEY, shown ? null : 'off'))
    .catch((error: unknown) => console.warn('Suggested prompts setting could not be saved', error))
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

const read = (): boolean => current === true

/** Whether this phone's chats offer the agent's suggested next prompt. */
export function useNativeChatPromptSuggestionsShown(): boolean {
  // A page reads the app's copy, which the app republishes when Settings changes it.
  const shellStorage = useShellStorage()
  const saved = useSyncExternalStore(subscribe, read, read)
  return shellStorage === null
    ? saved
    : parseShown(shellStorage[NATIVE_CHAT_PROMPT_SUGGESTIONS_KEY])
}
