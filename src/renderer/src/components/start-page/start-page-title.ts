import { basename } from '@/lib/path'
import type { Translate } from '@/i18n/use-translate'
import type { NativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import {
  NATIVE_CHAT_PASTED_TEXT_TOKEN,
  nativeChatPastedTextLabel
} from '@/store/native-chat/drafts/native-chat-pasted-text-reference'
import {
  isNativeChatPastedImagePath,
  isNativeChatPastedTextPath
} from '../../../../shared/native-chat/attachments/native-chat-image-label'
import { replaceImageReferences } from '../../../../shared/native-chat/attachments/native-chat-image-reference'
import {
  isAbsoluteChatPath,
  nativeChatAttachmentDisplay
} from '../../../../shared/native-chat/attachments/native-chat-text-attachment-references'

/** A task's own words, else the name of what is attached to it; blank for neither. */
export function startPageTaskTitle(
  { text, images }: Pick<NativeChatComposerDraft, 'text' | 'images'>,
  t: Translate
): string {
  const parts = replaceImageReferences(text, () => '').split(NATIVE_CHAT_PASTED_TEXT_TOKEN)
  // The tokens are at the odd places.
  const written = parts.filter((_, index) => index % 2 === 0).join('')
  const task = nativeChatAttachmentDisplay(written, isAbsoluteChatPath)
  const [file] = [...task.paths, ...images.map((image) => image.path || image.unavailableName)]
  return (
    task.text.trim() ||
    (file ? attachmentName(file, t) : parts.length > 1 ? nativeChatPastedTextLabel(t) : '')
  )
}

function attachmentName(path: string, t: Translate): string {
  if (isNativeChatPastedImagePath(path)) {
    return t('components.native-chat.composer.pastedImageLabel', 'Pasted image')
  }
  return isNativeChatPastedTextPath(path) ? nativeChatPastedTextLabel(t) : basename(path)
}
