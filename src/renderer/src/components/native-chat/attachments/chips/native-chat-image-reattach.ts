import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { NativeChatComposerImageAttachment } from './native-chat-image-attachment'
import { isNativeChatPastedImagePath } from '../../../../../../shared/native-chat/attachments/native-chat-image-label'

/** Pasted images can't be attached again, so their only action is removal; also Send's label while they hold it. */
export function nativeChatPastedImagesNotKeptReason(
  count: number,
  t: Translate = translate
): string {
  return count === 1
    ? t(
        'components.native-chat.composer.pastedImageNotKeptRemoveIt',
        'Pasted image not kept. Remove it.'
      )
    : t(
        'components.native-chat.composer.pastedImagesNotKeptRemoveThem',
        'Pasted images not kept. Remove them.'
      )
}

/** Unavailable images hold Send: remove-only when every one is a paste, otherwise remove or attach again. */
export function nativeChatAttachImagesAgainReason(
  attachments: readonly NativeChatComposerImageAttachment[],
  t: Translate = translate
): string | null {
  const unavailable = attachments.flatMap((attachment) =>
    attachment.unavailableName === undefined ? [] : [attachment.unavailableName]
  )
  if (unavailable.length === 0) {
    return null
  }
  if (unavailable.every((name) => isNativeChatPastedImagePath(name))) {
    return nativeChatPastedImagesNotKeptReason(unavailable.length, t)
  }
  return unavailable.length === 1
    ? t(
        'components.native-chat.composer.imageUnavailableToSend',
        'An image is unavailable. Remove or attach it again.'
      )
    : t(
        'components.native-chat.composer.imagesUnavailableToSend',
        'Some images are unavailable. Remove or attach them again.'
      )
}

/** A chip still saving, or one to attach again, has no path the agent can read yet. */
export function nativeChatImagesHoldSend(
  attachments: readonly NativeChatComposerImageAttachment[]
): boolean {
  return attachments.some(
    (attachment) => attachment.pending || attachment.unavailableName !== undefined
  )
}

export function nativeChatImageSendBlock(
  attachments: readonly NativeChatComposerImageAttachment[],
  t?: Translate
): { holdsSend: boolean; reason: string | null } {
  return {
    holdsSend: nativeChatImagesHoldSend(attachments),
    reason: nativeChatAttachImagesAgainReason(attachments, t)
  }
}
