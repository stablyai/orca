import { useSyncExternalStore } from 'react'

// The bot chat transcript view: every turn, or only the owner's conversation. One choice for every
// bot chat on this computer, kept across restarts.
const STORAGE_KEY = 'orca.nativeChat.botConversationView'

export type NativeChatBotConversationView = 'all' | 'mine'

let view: NativeChatBotConversationView | null = null
/** The choice could not be saved, so it holds for this session even while nothing listens. */
let unsaved = false
const listeners = new Set<() => void>()

function read(): NativeChatBotConversationView {
  if (view === null) {
    try {
      view = localStorage.getItem(STORAGE_KEY) === 'mine' ? 'mine' : 'all'
    } catch {
      view = 'all'
    }
  }
  return view
}

export function setNativeChatBotConversationView(next: NativeChatBotConversationView): void {
  view = next
  try {
    localStorage.setItem(STORAGE_KEY, next)
    unsaved = false
  } catch {
    // Storage full or blocked: the choice still holds for this session.
    unsaved = true
  }
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  // Another window may have changed it while nothing here listened.
  if (listeners.size === 0 && !unsaved) {
    view = null
  }
  listeners.add(listener)
  const onStorage = (event: StorageEvent): void => {
    if (event.key === STORAGE_KEY || event.key === null) {
      view = null
      unsaved = false
      listener()
    }
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useNativeChatBotConversationView(): NativeChatBotConversationView {
  return useSyncExternalStore(subscribe, read, () => 'all')
}
