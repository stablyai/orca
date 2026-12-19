import { translate } from '@/i18n/i18n'
import type { NativeChatNotesStatus } from './use-native-chat-notes-editor'
import { nativeChatNotesText, type NativeChatMediaNote } from './native-chat-media-notes'

/** Copy positions with image notes since the clipboard holds no marked image. */
export async function copyNativeChatNotesText(
  mediaName: string,
  notes: readonly NativeChatMediaNote[],
  write: (text: string) => Promise<unknown> = (text) => window.api.ui.writeClipboardText(text)
): Promise<boolean> {
  if (notes.length === 0) {
    return false
  }
  try {
    await write(nativeChatNotesText(mediaName, notes, null))
    return true
  } catch {
    return false
  }
}

/** Only close if the clipboard still describes every mark, including edits made during the write. */
export function nativeChatNotesRecovery({
  message,
  closeWithoutAdding,
  read,
  active,
  setStatus
}: {
  message: string
  closeWithoutAdding: () => void
  read: () => { title: string; notes: readonly NativeChatMediaNote[]; status: unknown }
  active: () => boolean
  setStatus: (status: NativeChatNotesStatus) => void
}): NativeChatNotesStatus {
  const line = (message: string): NativeChatNotesStatus => ({
    kind: 'error',
    message,
    discard: closeWithoutAdding,
    copy: (close) => void copy(close)
  })
  const copy = async (closeAfterCopy = false): Promise<void> => {
    if (!active()) {
      return
    }
    const from = read()
    const text = nativeChatNotesText(from.title, from.notes, null)
    const copied = await copyNativeChatNotesText(from.title, from.notes)
    const now = read()
    if (
      !active() ||
      now.status !== from.status ||
      nativeChatNotesText(now.title, now.notes, null) !== text
    ) {
      return
    }
    if (copied && closeAfterCopy) {
      closeWithoutAdding()
      return
    }
    setStatus(
      line(
        copied
          ? translate(
              'components.native-chat.notes.notesCopied',
              'Notes copied. Discard closes without adding them to the message.'
            )
          : translate('components.native-chat.notes.notesCopyFailed', 'Couldn’t copy the notes.')
      )
    )
  }
  return line(message)
}
