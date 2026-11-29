import { useSyncExternalStore } from 'react'
import type { NativeChatComposerNotice } from '../../composer/controls/native-chat-composer-notice'

// The one line a chat's message box shows when a viewer's notes couldn't be added to it. In the
// message box rather than a corner toast, so it sits beside what it talks about. It stays until
// dismissed or replaced: the user must not miss it, even when they come back to the chat later.

type NotesNotice = { text: string }

const notices = new Map<string, NotesNotice>()
const listeners = new Map<string, Set<() => void>>()

function notify(scopeKey: string): void {
  for (const listener of listeners.get(scopeKey) ?? []) {
    listener()
  }
}

/** Shows `text` in the chat's message box, replacing any earlier notes line. */
export function showNativeChatNotesNotice(scopeKey: string, notice: NotesNotice): void {
  notices.set(scopeKey, notice)
  notify(scopeKey)
}

/** Removes the line, only while it is still `notice`, so a newer line survives. */
function dismissNativeChatNotesNotice(scopeKey: string, notice: NotesNotice): void {
  if (notices.get(scopeKey) === notice && notices.delete(scopeKey)) {
    notify(scopeKey)
  }
}

function subscribe(scopeKey: string, listener: () => void): () => void {
  const set = listeners.get(scopeKey) ?? new Set()
  set.add(listener)
  listeners.set(scopeKey, set)
  return () => {
    set.delete(listener)
    if (set.size === 0) {
      listeners.delete(scopeKey)
    }
  }
}

const cached = new Map<NotesNotice, NativeChatComposerNotice>()

/** The chat's notes line as a message-box notice, or null. */
export function useNativeChatNotesNotice(
  scopeKey: string | undefined
): NativeChatComposerNotice | null {
  const notice = useSyncExternalStore(
    (listener) => (scopeKey ? subscribe(scopeKey, listener) : () => {}),
    () => (scopeKey ? (notices.get(scopeKey) ?? null) : null)
  )
  if (!notice || !scopeKey) {
    return null
  }
  // One notice object per line, so the message box doesn't re-render it as new.
  let shown = cached.get(notice)
  if (!shown) {
    shown = {
      key: 'native-chat-notes',
      kind: 'attachment',
      text: notice.text,
      onDismiss: () => dismissNativeChatNotesNotice(scopeKey, notice)
    }
    cached.clear()
    cached.set(notice, shown)
  }
  return shown
}

/** Test-only: forget every line. */
export function resetNativeChatNotesNoticesForTests(): void {
  notices.clear()
  listeners.clear()
  cached.clear()
}
