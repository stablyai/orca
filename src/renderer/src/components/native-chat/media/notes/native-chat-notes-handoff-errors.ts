// Why handing notes off failed, and what the viewer says for each; the words stay in the viewer.

import type { Translate } from '@/i18n/use-translate'
import {
  nativeChatNotesCloseBlockedText,
  type NativeChatNotesBlocked
} from './native-chat-notes-reasons'

/** The frame to draw on is over the size notes are drawn on (a video frame can be). */
export class NativeChatNotesTooLargeError extends Error {
  constructor() {
    super('The image is too large to draw notes on.')
  }
}

/** Other notes being added or kept open in this window hold the room drawn images need now; it
 *  frees as they finish. */
export class NativeChatNotesBusyError extends Error {
  constructor() {
    super('Other notes are using the room for drawn images.')
  }
}

/** The message box stopped taking notes while they were being added; nothing was kept there. */
export class NativeChatNotesBlockedError extends Error {
  constructor(readonly blocked: Exclude<NativeChatNotesBlocked, null>) {
    super(`The message box can't take notes now (${blocked}).`)
  }
}

/** What Close says when handing the notes off failed, beside Discard: short, so a refused image
 *  reads as not added. */
export function nativeChatNotesCloseErrorText(t: Translate, error: unknown): string {
  if (error instanceof NativeChatNotesBlockedError) {
    return nativeChatNotesCloseBlockedText(t, error.blocked)
  }
  if (error instanceof NativeChatNotesBusyError) {
    return t(
      'components.native-chat.notes.closeBusy',
      'Busy adding other notes. Close again in a moment.'
    )
  }
  return error instanceof NativeChatNotesTooLargeError
    ? t('components.native-chat.notes.closeTooLarge', 'Too large to draw notes on.')
    : t('components.native-chat.notes.closeFailed', 'Couldn’t add the marked image.')
}
