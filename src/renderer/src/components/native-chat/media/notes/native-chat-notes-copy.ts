import { useMemo } from 'react'
import type { NativeChatNotesEditor } from './use-native-chat-notes-editor'
import type { Translate } from '@/i18n/use-translate'
import { nativeChatNotesText, type NativeChatMediaNote } from './native-chat-media-notes'

/** Copies the notes as the text Close would add to the message, so a Close that can't add them
 *  (a command in the box, say) never leaves Discard as the only way out. True once copied. */
export async function copyNativeChatNotesText(
  mediaName: string,
  notes: readonly NativeChatMediaNote[],
  write: (text: string) => Promise<unknown> = (text) => window.api.ui.writeClipboardText(text)
): Promise<boolean> {
  if (notes.length === 0) {
    return false
  }
  try {
    // No image went into the message, so frames are named by their time only.
    await write(nativeChatNotesText(mediaName, notes, null))
    return true
  } catch {
    return false
  }
}

/** Copy notes on a line beside Discard: `onCopied` says how it went only if nothing changed while
 *  the clipboard was written, the line Copy was pressed on still shown and the notes still copying
 *  to the same text. Otherwise "copied" beside Discard would cover notes placed or typed since. */
export function copyNativeChatNotesIfUnchanged(
  read: () => { title: string; notes: readonly NativeChatMediaNote[]; status: unknown },
  onCopied: (copied: boolean) => void
): void {
  const from = read()
  const text = nativeChatNotesText(from.title, from.notes, null)
  void copyNativeChatNotesText(from.title, from.notes).then((copied) => {
    const now = read()
    if (now.status === from.status && nativeChatNotesText(now.title, now.notes, null) === text) {
      onCopied(copied)
    }
  })
}

/** What the panel says after Copy notes: copied, and Discard still closes without them. */
export function nativeChatNotesCopiedText(t: Translate, copied: boolean): string {
  return copied
    ? t(
        'components.native-chat.notes.notesCopied',
        'Notes copied. Discard closes without adding them to the message.'
      )
    : t('components.native-chat.notes.notesCopyFailed', 'Couldn’t copy the notes.')
}

/** The viewer's notes with the one still being typed (a new note, or a changed one) as written. */
export function nativeChatNotesWithUnadded(
  editor: Pick<NativeChatNotesEditor, 'notes' | 'pending' | 'editing' | 'draftText' | 'hasUnadded'>
): readonly NativeChatMediaNote[] {
  if (!editor.hasUnadded) {
    return editor.notes
  }
  const text = editor.draftText.trim()
  if (editor.pending) {
    return [...editor.notes, { ...editor.pending, text }]
  }
  const editing = editor.editing
  return editing
    ? editor.notes.map((note) => (note.id === editing.id ? { ...note, text } : note))
    : editor.notes
}

// A pending note keeps its identity while the agent menu is open across unrelated renders.
export function useNativeChatNotesSnapshot({
  notes,
  pending,
  editing,
  draftText,
  hasUnadded
}: NativeChatNotesEditor) {
  return useMemo(
    () => nativeChatNotesWithUnadded({ notes, pending, editing, draftText, hasUnadded }),
    [notes, pending, editing, draftText, hasUnadded]
  )
}
