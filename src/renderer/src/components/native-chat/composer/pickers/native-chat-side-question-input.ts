import { translate } from '@/i18n/i18n'
import { splitImageReferences } from '../../../../../../shared/native-chat/attachments/native-chat-image-reference'
import type { NativeChatComposerImageAttachment } from '../../attachments/chips/native-chat-image-attachment'
import { nativeChatAttachImagesAgainReason } from '../../attachments/chips/native-chat-image-reattach'
import type { NativeChatComposerDraftImage } from '../../drafts/native-chat-composer-draft-storage'
import {
  captureNativeChatStagedInput,
  hasNativeChatStagedFiles,
  hasRestoredNativeChatDraftPaths
} from '../../drafts/native-chat-draft-attachment-staging'
import type { NativeChatSideChat } from '../../messages/actions/use-native-chat-side-chat'
import { nativeChatStructuredPrompt } from '../submit/native-chat-structured-composer-dispatch'

export function sideQuestionAttachmentError(
  question: string,
  images: readonly NativeChatComposerDraftImage[],
  pending: readonly NativeChatComposerImageAttachment[],
  acceptsImages: boolean | undefined
): string | null {
  if (pending.length) {
    return translate(
      'components.native-chat.composer.waitingForUpload',
      'Waiting for upload to finish…'
    )
  }
  if (images.length && !acceptsImages) {
    return translate(
      'components.native-chat.sideChat.textOnly',
      'Side chats take text only. Remove attachments, then send it again.'
    )
  }
  if (
    images.some((image) => !image.path) ||
    splitImageReferences(question).some(
      (part) => typeof part !== 'string' && !images.some((image) => image.id === part.attachmentId)
    )
  ) {
    return translate(
      'components.native-chat.composer.removeImageToSend',
      "An image couldn't be brought back. Remove it to send."
    )
  }
  return nativeChatAttachImagesAgainReason(images)
}

export async function nativeChatSideQuestion(
  sideChat: NativeChatSideChat,
  question: string,
  images: readonly NativeChatComposerDraftImage[],
  scope: string,
  worktreeId?: string
) {
  if (!images.length) {
    return sideChat.open(question ? { question } : {})
  }
  const input = {
    text: nativeChatStructuredPrompt(question, images),
    attachments: images.map(({ path, connectionId }) => ({ path, previewUri: path, connectionId }))
  }
  const staged =
    hasNativeChatStagedFiles(scope) || hasRestoredNativeChatDraftPaths(scope)
      ? captureNativeChatStagedInput(scope, input)
      : undefined
  try {
    return await sideChat.open({
      question: input.text,
      promptAttachments: input.attachments,
      ...(staged
        ? {
            preparePrompt: (sessionId, target) =>
              staged.prepare(input, {
                sessionId,
                worktreeId,
                runtimeEnvironmentId: target.kind === 'environment' ? target.environmentId : null
              })
          }
        : {})
    })
  } finally {
    staged?.release()
  }
}
