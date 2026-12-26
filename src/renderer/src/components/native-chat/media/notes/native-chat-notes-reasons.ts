import type { NativeChatNotesStatus } from './use-native-chat-notes-editor'
import type { Translate } from '@/i18n/use-translate'

/** Sources above this many pixels are view-only: drawing notes on them would hold too large a
 *  decoded image while the marked copy is made. */
export const NATIVE_CHAT_NOTES_MAX_SOURCE_PIXELS = 33_000_000

/** Why notes can't be drawn on this media, shown on its Annotate button; null when they can. */
export function nativeChatAnnotateReason(
  t: Translate,
  annotatable: boolean,
  size: { width: number; height: number } | undefined
): string | null {
  if (!annotatable) {
    return t(
      'components.native-chat.notes.annotateUnavailable',
      'Notes can’t be drawn on this image.'
    )
  }
  if (size && size.width * size.height > NATIVE_CHAT_NOTES_MAX_SOURCE_PIXELS) {
    return t(
      'components.native-chat.notes.annotateTooLarge',
      'This image is too large to draw notes on (over 33 megapixels).'
    )
  }
  return null
}

export const notePlacement = {
  stepBlocked: (t: Translate) =>
    t('components.native-chat.notes.stepBlocked', 'Close or clear notes to move between images'),
  label: (t: Translate) =>
    t(
      'components.native-chat.notes.mediaLabel',
      'Media. Click to pin a spot or drag to box an area; Enter pins the center.'
    ),
  locked(t: Translate, original: string | null, failed: boolean, draftOnly: boolean): string {
    if (failed) {
      return t(
        'components.native-chat.notes.annotateUnavailable',
        'Notes can’t be drawn on this image.'
      )
    }
    if (original && draftOnly) {
      return t(
        'components.native-chat.notes.imageChangedDraft',
        'Image changed. Discard this note to see the new image.'
      )
    }
    return original
      ? t(
          'components.native-chat.notes.imageChanged',
          'Image changed. Clear notes to add new ones.'
        )
      : t('components.native-chat.notes.imageNotReady', 'The image isn’t ready yet.')
  }
}

/** Why the chat's message box can't take notes now; null when it can. */
export type NativeChatNotesBlocked =
  | 'unavailable'
  | 'images'
  | 'editing'
  | 'goal'
  | 'command'
  | null

/** Why Close can't add the notes now: short, as it sits beside Discard on a narrow window too. */
export function nativeChatNotesCloseBlockedText(
  t: Translate,
  blocked: Exclude<NativeChatNotesBlocked, null>
): string {
  switch (blocked) {
    case 'unavailable':
      return t('components.native-chat.notes.closeNoMessageBox', 'No message box to add notes to.')
    case 'images':
      return t('components.native-chat.notes.closeNoImages', 'This chat takes no images.')
    case 'editing':
      return t('components.native-chat.notes.closeEditingQueued', 'Finish the queued edit first.')
    case 'goal':
      return t('components.native-chat.notes.closeGoal', 'Goals can’t include images.')
    case 'command':
      return t('components.native-chat.notes.closeCommand', 'Message box has a command.')
  }
}

export function notesStatusText(
  t: Translate,
  status: NativeChatNotesStatus | null,
  count: number,
  inTab = false
): string {
  return status?.kind === 'error'
    ? status.message
    : status?.kind === 'frame-limit'
      ? inTab
        ? t('mediaPreview.frameLimit', 'Up to 8 frames. Remove notes from a frame to mark another.')
        : t(
            'components.native-chat.notes.frameLimit',
            'Up to 8 video frames per message. Close to add these notes first, or add this note at a time that already has notes.'
          )
      : t('components.native-chat.notes.removed', '{{count}} removed', { count })
}

export function notesCloseHint(
  t: Translate,
  videoContext?: 'chat',
  status?: NativeChatNotesStatus | null
): string {
  if (status?.kind === 'error' && status.copy) {
    return t(
      'components.native-chat.notes.copyToRecover',
      'Copy notes, paste them somewhere safe, then Discard to close.'
    )
  }
  if (videoContext === 'chat') {
    return t('components.native-chat.notes.draftOnly', 'Notes go to your draft. Nothing is sent.')
  }
  return t('components.native-chat.notes.closeAdds', 'Added to your message when you close')
}
