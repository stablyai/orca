import { useCallback, useEffect, useRef } from 'react'
import {
  localImageCacheOwnerKeyFromScope,
  mobileLocalImageCache
} from '../../../../files/attachments/mobile-local-image-cache'
import {
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
  removeMobileNativeChatDraftImages
} from '../drafts/mobile-native-chat-draft-inputs'
import type { PrepareOfflineQueuedImages } from '../delivery/use-mobile-native-chat-offline-sends'
import type { PendingNativeChatImage } from './mobile-native-chat-image-attachment'
import {
  enqueueCachedChipUpload,
  imageExpiredMessage,
  readBackCachedChipThumbnails,
  retryCachedChip,
  uploadFailedMessage,
  uploadQueuedNativeChatImages,
  type CachedChipUploadDeps
} from './mobile-native-chat-cached-image-chips'

export type MobileNativeChatCachedImageChips = ReturnType<
  typeof useMobileNativeChatCachedImageChips
>

/** The composer's picks kept on the phone: their uploads, retries, removal and queued sends. */
export function useMobileNativeChatCachedImageChips({
  scopeKey,
  attachments,
  live,
  chipUploadDeps,
  showToast
}: {
  scopeKey: string | null
  attachments: readonly PendingNativeChatImage[]
  /** Connected with the chat ready; the deps re-check that state when an upload starts. */
  live: boolean
  chipUploadDeps: () => CachedChipUploadDeps | null
  showToast: (message: string, durationMs?: number) => void
}) {
  // Event-driven, never polled: a waiting chip goes as soon as the chat can take it, a failed one
  // only on a fresh connection, so a host that keeps refusing cannot loop.
  const wasLive = useRef(false)
  useEffect(() => {
    const reconnected = live && !wasLive.current
    wasLive.current = live
    const deps = live ? chipUploadDeps() : null
    if (!scopeKey) {
      return
    }
    readBackCachedChipThumbnails(scopeKey, attachments)
    const destination = mobileNativeChatDraftDestination(scopeKey)
    for (const { id, path, cacheId, uploadState } of attachments) {
      if (
        deps &&
        !path &&
        cacheId &&
        (uploadState === 'waiting' || (reconnected && uploadState === 'failed'))
      ) {
        enqueueCachedChipUpload(destination, id, deps)
      }
    }
  }, [attachments, chipUploadDeps, live, scopeKey])

  const removeAttachment = useCallback(
    (id: string): void => {
      if (!scopeKey) {
        return
      }
      const removed = readMobileNativeChatDraftInputs(scopeKey).images.find(
        (image) => image.id === id
      )
      removeMobileNativeChatDraftImages(scopeKey, [id])
      if (removed?.cacheId) {
        void mobileLocalImageCache.remove(
          removed.cacheId,
          localImageCacheOwnerKeyFromScope(scopeKey)
        )
      }
    },
    [scopeKey]
  )

  const retryAttachment = useCallback(
    (id: string): void => {
      if (scopeKey) {
        retryCachedChip(scopeKey, id, live ? chipUploadDeps() : null)
      }
    },
    [chipUploadDeps, live, scopeKey]
  )

  const noticeBrokenAttachment = useCallback(
    (image: PendingNativeChatImage): void =>
      showToast(
        image.uploadState === 'missing' ? imageExpiredMessage() : uploadFailedMessage(),
        1500
      ),
    [showToast]
  )

  const prepareQueuedImages = useCallback<PrepareOfflineQueuedImages>(
    async (target, queued) => {
      const deps = chipUploadDeps()
      return deps ? uploadQueuedNativeChatImages(target, queued, deps) : 'failed'
    },
    [chipUploadDeps]
  )

  return { removeAttachment, retryAttachment, noticeBrokenAttachment, prepareQueuedImages }
}
