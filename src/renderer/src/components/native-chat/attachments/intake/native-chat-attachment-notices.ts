import { translate } from '../../../../i18n/i18n'
import type { Translate } from '../../../../i18n/use-translate'
import { NATIVE_FILE_DROP_MAX_PATHS } from '../../../../../../shared/file-import/native-file-drop'
import { isNativeChatPastedImagePath } from '../../../../../../shared/native-chat/attachments/native-chat-image-label'
import { browserAttachmentTokenName } from '../../../../lib/files/drop/browser-attachment-files'
import { nativeChatPastedImagesNotKeptReason } from '../chips/native-chat-image-reattach'
import { nativeChatNoticeNamingFile } from '../../composer/controls/native-chat-notice-file-names'

export function nativeChatWorktreeNotReadyNotice(): string {
  return translate(
    'components.native-chat.composer.worktreeNotReady',
    'Worktree not ready — try again in a moment.'
  )
}

export function nativeChatAttachmentOwnerChangedNotice(): string {
  return translate(
    'components.native-chat.composer.attachmentOwnerChanged',
    'This workspace changed hosts while attaching — drop the files again.'
  )
}

export function nativeChatAttachmentUnreadableNotice(): string {
  return translate(
    'components.native-chat.composer.attachmentUnreadable',
    "Couldn't read the dropped files."
  )
}

/**
 * One notice for browser attachments a send couldn't read, chosen only from where each sat in the message:
 * any reference → only the references, with the action that works for them (a reattach alone adds a second
 * reference); images only → the file images (their chips carry "Attach again"); pastes only → the remove-only
 * line. One file is named, its name shortened to keep the row on one line; more are counted, as chips name them.
 */
export function nativeChatUnreadableAttachmentsNotice(
  dead: { images: readonly string[]; references: readonly string[] },
  t: Translate = translate
): string {
  const references = dead.references.map(browserAttachmentTokenName)
  if (references.length === 1) {
    const file = references[0]
    return nativeChatNoticeNamingFile(
      t(
        'components.native-chat.composer.removeFileAndAttachAgain',
        'Remove {{file}} and attach again.',
        { file }
      ),
      file
    )
  }
  if (references.length > 1) {
    return t(
      'components.native-chat.composer.removeFilesAndAttachAgain',
      'Remove {{count}} files and attach again.',
      { count: references.length, defaultValue_one: 'Remove {{count}} file and attach again.' }
    )
  }
  const names = dead.images.map(browserAttachmentTokenName)
  const files = names.filter((name) => !isNativeChatPastedImagePath(name))
  if (files.length === 1) {
    return nativeChatNoticeNamingFile(nativeChatAttachFailedNotice(files), files[0])
  }
  if (files.length > 1) {
    return t(
      'components.native-chat.composer.attachFailedImages',
      "Couldn't attach {{count}} images.",
      { count: files.length, defaultValue_one: "Couldn't attach {{count}} image." }
    )
  }
  return names.length > 0
    ? nativeChatPastedImagesNotKeptReason(names.length, t)
    : nativeChatAttachmentUnreadableNotice()
}

/** Name every failed attachment and include their common cause when available. */
export function nativeChatAttachFailedNotice(names: readonly string[], cause = ''): string {
  const files = names.join(', ')
  const reason = cause.trim().replace(/[^.!?。！？]$/u, '$&.')
  return reason
    ? translate(
        'components.native-chat.composer.attachFailedBecause',
        "Couldn't attach {{files}}. {{reason}}",
        { files, reason }
      )
    : translate('components.native-chat.composer.attachFailed', "Couldn't attach {{files}}.", {
        files
      })
}

export function nativeChatTooManyAttachmentsNotice(): string {
  return translate(
    'components.native-chat.composer.tooManyAttachments',
    'Attach {{value0}} or fewer files at a time.',
    { value0: NATIVE_FILE_DROP_MAX_PATHS }
  )
}

export function nativeChatLocalAttachmentUnsupportedNotice(): string {
  return translate(
    'components.native-chat.composer.localAttachmentUnsupported',
    'Local attachments are not available for remote sessions.'
  )
}
