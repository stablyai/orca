import { useSyncExternalStore } from 'react'

// The bot chat transcript view: every turn, or only the owner's conversation. One choice for every
// bot chat on this computer, kept across restarts.
const STORAGE_KEY = 'orca.nativeChat.botConversationView'

export type NativeChatBotConversationView = 'all' | 'mine'

let view: NativeChatBotConversationView | null = null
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
  } catch {
    // Storage full or blocked: the choice still holds for this session.
  }
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  // Another window may have changed it while nothing here listened.
  if (listeners.size === 0) {
    view = null
  }
  listeners.add(listener)
  const onStorage = (event: StorageEvent): void => {
    if (event.key === STORAGE_KEY || event.key === null) {
      view = null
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
