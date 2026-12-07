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

/** What the panel says after Copy notes: copied, and Discard still closes without them. */
export function nativeChatNotesCopiedText(t: Translate, copied: boolean): string {
  return copied
    ? t(
        'components.native-chat.notes.notesCopied',
        'Notes copied. Discard closes without adding them to the message.'
      )
    : t('components.native-chat.notes.notesCopyFailed', 'Couldn’t copy the notes.')
}
