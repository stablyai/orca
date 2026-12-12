import {
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs,
  type MobileNativeChatDraftDestination
} from '../drafts/mobile-native-chat-draft-inputs'
import { localImageCacheOwnerKeyFromScope } from '../../../../files/attachments/mobile-local-image-cache-format'
import {
  createCachedImageStore,
  LocalImageCacheRefusal,
  localImageCacheRefusalMessage,
  publishCachedChip,
  type CachedChipUploadDeps
} from './mobile-native-chat-cached-image-chips'
import {
  countNativeChatDraftImagesInFlight,
  createNativeChatDraftImageReservation
} from '../drafts/mobile-native-chat-draft-image-reservations'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { translate } from '../../../../i18n/mobile-i18n'
import { CLIPBOARD_IMAGE_TOO_LARGE_ERROR } from '../../../../../../src/shared/clipboard/clipboard-image'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../../../transport/connection/connection-state'
import { useMediaPicker } from '../../../../platform/media-picking/media-picker'
import {
  ImageLibraryPermissionError,
  type MobileImageSource
} from '../../../../platform/media-picking/media-picker-contract'
import {
  uploadMobileNativeChatImages,
  type PendingNativeChatImage
} from './mobile-native-chat-image-attachment'
import {
  readMobilePastedImages,
  type MobilePastedImages
} from './mobile-native-chat-composer-paste'
import { useClipboardReader } from '../../../../platform/clipboard/clipboard'
import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '../../../../../../src/shared/agent-session/agent-session-attachments'
import {
  fitMobileAgentImages,
  MobileImageCountError
} from '../../../../files/attachments/mobile-agent-image-fit'

type CurrentRef<T> = { readonly current: T }
type UploadedNativeChatImage = Omit<PendingNativeChatImage, 'id'>
type ShowToast = (message: string, durationMs?: number) => void

export function useMobileNativeChatImageUpload(args: {
  client: RpcClient | null
  activeHandleRef: CurrentRef<string | null>
  getActiveWorktreeConnectionId: () => Promise<string | null>
  connState: ConnectionState
  scopeKey: string | null
  structuredNativeChat: boolean
  showToast: ShowToast
  onImagesUploaded: (
    scope: MobileNativeChatDraftDestination,
    images: UploadedNativeChatImage[]
  ) => void
  onUploadStart?: () => void
  onError?: () => void
}): {
  attachImage: (source: MobileImageSource | MobilePastedImages) => Promise<void>
  isAttaching: boolean
  /** What a cached chip's upload needs, or null while the chat can't take one. */
  chipUploadDeps: () => CachedChipUploadDeps | null
} {
  const {
    activeHandleRef,
    client,
    connState,
    getActiveWorktreeConnectionId,
    onUploadStart,
    onError,
    onImagesUploaded,
    scopeKey,
    showToast,
    structuredNativeChat
  } = args
  const [isAttaching, setIsAttaching] = useState(false)
  const picker = useMediaPicker()
  const clipboard = useClipboardReader()
  const attachingCount = useRef(0)
  const connStateRef = useRef(connState)
  useLayoutEffect(() => {
    connStateRef.current = connState
  }, [connState])

  const canUploadNow = useCallback(
    () =>
      client !== null &&
      connStateRef.current === 'connected' &&
      (activeHandleRef.current !== null || structuredNativeChat),
    [activeHandleRef, client, structuredNativeChat]
  )
  const chipUploadDeps = useCallback(
    (): CachedChipUploadDeps | null =>
      client && canUploadNow()
        ? {
            client,
            getConnectionId: getActiveWorktreeConnectionId,
            isReady: canUploadNow,
            showToast
          }
        : null,
    [canUploadNow, client, getActiveWorktreeConnectionId, showToast]
  )

  const attachImage = useCallback(
    async (source: MobileImageSource | MobilePastedImages): Promise<void> => {
      const scope = scopeKey
      // A tab's picks are kept on the phone first, so they attach offline too; other composers upload directly.
      const ownerKey = localImageCacheOwnerKeyFromScope(scope)
      if (!scope || (ownerKey === null && !canUploadNow())) {
        return
      }
      const destination = mobileNativeChatDraftDestination(scope)
      const availableSlots = (): number =>
        AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT -
        readMobileNativeChatDraftInputs(destination.scope).images.length -
        countNativeChatDraftImagesInFlight(destination.scope)
      // Refuse before opening the picker or mutating pending state when no slot is left.
      if (availableSlots() < 1) {
        onError?.()
        showToast(
          translate(
            'chat.useImageUpload.imageCountLimit',
            'Up to {{max}} images per message. Remove other images or split the screenshot.',
            { max: AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT }
          ),
          3000
        )
        return
      }
      updateMobileNativeChatDraftInputs(destination, (inputs) => ({
        ...inputs,
        pending: (inputs.pending ?? 0) + 1
      }))
      let started = false
      const uploadedImages: UploadedNativeChatImage[] = []
      let uploadError: unknown = null
      const reservation = createNativeChatDraftImageReservation(destination)
      const cached =
        ownerKey === null
          ? null
          : createCachedImageStore({
              ownerKey,
              client,
              canUploadNow,
              getConnectionId: getActiveWorktreeConnectionId
            })
      try {
        await uploadMobileNativeChatImages(source, {
          canContinue: () => destination.active,
          client,
          getConnectionId: getActiveWorktreeConnectionId,
          pickImages: (from) =>
            typeof from === 'string'
              ? picker.pickImages(from)
              : readMobilePastedImages(from, clipboard),
          // Reservations include this pick's own buffered and in-flight tiles as well as overlapping picks.
          remainingImageSlots: availableSlots,
          reserveImageSlots: (count) => {
            if (count > availableSlots()) {
              return null
            }
            reservation.add(count)
            let unconfirmed = count
            return {
              confirmTile: () => {
                // Re-check in case the destination redirected to a fuller draft during save.
                const otherInFlight = reservation.countOtherInFlight()
                const draftCount = readMobileNativeChatDraftInputs(destination.scope).images.length
                if (
                  draftCount + otherInFlight + uploadedImages.length + 1 >
                  AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT
                ) {
                  return false
                }
                unconfirmed -= 1
                return true
              },
              releaseUnconfirmed: () => {
                if (unconfirmed > 0) {
                  reservation.add(-unconfirmed)
                  unconfirmed = 0
                }
              }
            }
          },
          onImageUploaded: (image) => {
            if (!cached || !image.cacheId) {
              uploadedImages.push(image)
              return
            }
            // A kept chip shows at once and counts in the draft, no longer in this pick's hold.
            publishCachedChip(
              destination,
              image,
              chipUploadDeps(),
              cached.takeInHand(image.cacheId)
            )
            reservation.add(-1)
            return true
          },
          onUploadStart: () => {
            started = true
            attachingCount.current += 1
            setIsAttaching(true)
            onUploadStart?.()
          },
          fitImages: (image, maxImages, canContinue) =>
            fitMobileAgentImages(image, maxImages, canContinue, { includeThumbnail: !!cached }),
          ...(cached ? { storeImage: cached.storeImage, discardStored: cached.discardStored } : {})
        })
      } catch (error) {
        uploadError = error
      } finally {
        // Release the reservation and revalidate buffered tiles against the final destination in one turn.
        reservation.release()
        if (uploadedImages.length > 0 && destination.active) {
          const publishableSlots = Math.max(
            0,
            AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT -
              readMobileNativeChatDraftInputs(destination.scope).images.length -
              countNativeChatDraftImagesInFlight(destination.scope)
          )
          if (uploadedImages.length > publishableSlots) {
            uploadError ??= new MobileImageCountError()
          }
          const toPublish = uploadedImages.slice(0, publishableSlots)
          if (toPublish.length > 0) {
            onImagesUploaded(destination, toPublish)
          }
        }
        if (started) {
          attachingCount.current -= 1
          if (attachingCount.current === 0) {
            setIsAttaching(false)
          }
        }
      }
      updateMobileNativeChatDraftInputs(destination, (inputs) => ({
        ...inputs,
        pending: Math.max(0, (inputs.pending ?? 0) - 1)
      }))
      if (uploadError !== null && destination.active) {
        const message = uploadError instanceof Error ? uploadError.message : String(uploadError)
        onError?.()
        if (uploadError instanceof LocalImageCacheRefusal) {
          showToast(localImageCacheRefusalMessage(uploadError), 2000)
          return
        }
        if (uploadError instanceof ImageLibraryPermissionError) {
          showToast(
            translate('chat.useImageUpload.permissionDenied', 'Photo permission denied'),
            1500
          )
          return
        }
        if (uploadError instanceof MobileImageCountError) {
          showToast(
            translate(
              'chat.useImageUpload.imageCountLimit',
              'Up to {{max}} images per message. Remove other images or split the screenshot.',
              { max: AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT }
            ),
            3000
          )
          return
        }
        if (message === CLIPBOARD_IMAGE_TOO_LARGE_ERROR) {
          showToast(
            translate('chat.useImageUpload.imageTooLarge', 'Image too large to attach'),
            1500
          )
          return
        }
        // An offline pick reaches these checks too; only an otherwise unexplained failure blames the connection.
        if (connStateRef.current !== 'connected') {
          showToast(
            translate('chat.useImageUpload.disconnected', 'Attach failed (disconnected)'),
            1500
          )
          return
        }
        showToast(translate('chat.useImageUpload.attachFailed', 'Attach failed'), 1500)
      }
    },
    [
      canUploadNow,
      chipUploadDeps,
      client,
      getActiveWorktreeConnectionId,
      onUploadStart,
      onError,
      onImagesUploaded,
      clipboard,
      picker,
      scopeKey,
      showToast
    ]
  )

  return { attachImage, isAttaching, chipUploadDeps }
}
