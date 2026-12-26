import { useMemo, useSyncExternalStore } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import type { NativeChatComposerNotice } from '../../composer/controls/native-chat-composer-notice'

// The line a chat's message box shows when a viewer's notes couldn't be added to it. In the
// message box rather than a corner toast, so it sits beside what it talks about. It stays until
// dismissed: the user must not miss it, even when they come back to the chat later. A later loss
// adds to the line rather than replacing it, so every loss not yet dismissed is named.

type NotesNotice = { text: string; copyText: string }

const notices = new Map<string, readonly NotesNotice[]>()
const listeners = new Map<string, Set<() => void>>()

function notify(scopeKey: string): void {
  for (const listener of listeners.get(scopeKey) ?? []) {
    listener()
  }
}

/** Adds `text` to the chat's notes line, after any loss not yet dismissed. */
export function showNativeChatNotesNotice(scopeKey: string, notice: NotesNotice): void {
  notices.set(scopeKey, [...(notices.get(scopeKey) ?? []), notice])
  notify(scopeKey)
}

/** Removes the losses the line showed, so one added since it was shown survives. */
function dismissNativeChatNotesNotice(scopeKey: string, shown: readonly NotesNotice[]): void {
  const held = notices.get(scopeKey) ?? []
  const left = held.filter((notice) => !shown.includes(notice))
  if (left.length === held.length) {
    return
  }
  if (left.length > 0) {
    notices.set(scopeKey, left)
  } else {
    notices.delete(scopeKey)
  }
  notify(scopeKey)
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

/** The chat's notes line as a message-box notice, or null. */
export function useNativeChatNotesNotice(
  scopeKey: string | undefined
): NativeChatComposerNotice | null {
  const t = useTranslate()
  const held = useSyncExternalStore(
    (listener) => (scopeKey ? subscribe(scopeKey, listener) : () => {}),
    () => (scopeKey ? (notices.get(scopeKey) ?? null) : null)
  )
  return useMemo<NativeChatComposerNotice | null>(() => {
    if (!held || !scopeKey) {
      return null
    }
    return {
      key: 'native-chat-notes',
      kind: 'attachment',
      // The same loss twice (two viewers of one image) is named once.
      text: [...new Set(held.map(({ text }) => text))].join(' '),
      action: {
        label: t('components.native-chat.notes.copyNotes', 'Copy notes'),
        onClick: () => {
          void copyClipboardText({
            text: held.map(({ copyText }) => copyText).join('\n\n'),
            successMessage: t('components.native-chat.copyMessage.copied', 'Copied'),
            failureMessage: t(
              'components.native-chat.notes.notesCopyFailed',
              'Couldn’t copy the notes.'
            )
          })
        }
      },
      onDismiss: () => dismissNativeChatNotesNotice(scopeKey, held)
    }
  }, [held, scopeKey, t])
}
