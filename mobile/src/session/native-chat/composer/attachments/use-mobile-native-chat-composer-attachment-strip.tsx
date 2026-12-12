import { useState } from 'react'
import { AccessibilityInfo } from 'react-native'
import { triggerError } from '../../../../platform/haptics/haptics'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { MobileNativeChatComposerProps } from '../mobile-native-chat-composer-props'
import { MobileNativeChatComposerAttachments } from './MobileNativeChatComposerAttachments'
import {
  effectivePendingNativeChatImageUploadState,
  type PendingNativeChatImage
} from './mobile-native-chat-image-attachment'
import type { PendingNativeChatFile } from './mobile-native-chat-file-attachment'

const NO_ATTACHMENTS: PendingNativeChatImage[] = []
const NO_FILES: PendingNativeChatFile[] = []

/** The composer's attachment strip and what it holds Send for. */
export function useMobileNativeChatComposerAttachmentStrip({
  attachments = NO_ATTACHMENTS,
  structured,
  offline = false,
  editSession,
  onRemoveAttachment,
  cachedImageChips
}: Pick<
  MobileNativeChatComposerProps,
  | 'attachments'
  | 'structured'
  | 'offline'
  | 'editSession'
  | 'onRemoveAttachment'
  | 'cachedImageChips'
>) {
  const t = useMobileTranslation()
  const [revealImage, setRevealImage] = useState<{ readonly id: string } | null>(null)
  const files = structured?.files ?? NO_FILES
  // Offline a chip waiting for the host may still queue; online it is about to upload, so Send waits.
  const imagesUploading = attachments.some((image) => {
    const state = effectivePendingNativeChatImageUploadState(image)
    return (
      state === 'uploading' ||
      (state === 'waiting' && !offline) ||
      (!image.path && state === 'uploaded')
    )
  })
  const broken = attachments.find(
    (image) => image.uploadState === 'failed' || image.uploadState === 'missing'
  )
  const locked = editSession?.locked === true
  // The toast for sighted users, the same words for a screen reader.
  const notice = (image: PendingNativeChatImage): void => {
    cachedImageChips?.noticeBrokenAttachment(image)
    AccessibilityInfo.announceForAccessibility(
      image.uploadState === 'missing'
        ? t('chat.composerAttachments.imageExpired', 'Image expired')
        : t('chat.composerAttachments.uploadFailed', 'Upload failed')
    )
  }
  return {
    count: attachments.length + files.length,
    busy: imagesUploading || files.some((file) => file.path === null),
    /** Send stays tappable past a failed or expired chip only to point at it; true when it did. */
    revealBroken: (): boolean => {
      if (!broken) {
        return false
      }
      setRevealImage({ id: broken.id })
      triggerError()
      notice(broken)
      return true
    },
    strip: (
      <MobileNativeChatComposerAttachments
        images={attachments}
        files={files}
        onRemoveImage={locked ? undefined : onRemoveAttachment}
        onRemoveFile={locked ? undefined : structured?.onRemoveFile}
        onRetryImage={locked ? undefined : cachedImageChips?.retryAttachment}
        onExpiredImage={(id) => {
          const image = attachments.find((chip) => chip.id === id)
          if (image) {
            notice(image)
          }
        }}
        revealImage={revealImage}
      />
    )
  }
}
