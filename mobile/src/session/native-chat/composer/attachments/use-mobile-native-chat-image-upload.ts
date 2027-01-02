import { mobileFileLimitMessage } from '../../../../files/attachments/mobile-file-limit-message'
import { countMobileNativeChatDraftImagesWithRecoverableSends } from '../delivery/mobile-native-chat-in-flight-sends'
import {
  mobileNativeChatDraftDestination,
  updateMobileNativeChatDraftInputs,
  type MobileNativeChatDraftDestination
} from '../drafts/mobile-native-chat-draft-inputs'
import {
  countNativeChatDraftImagesInFlight,
  createNativeChatDraftImageReservation
} from '../drafts/mobile-native-chat-draft-image-reservations'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { translate } from '../../../../i18n/mobile-i18n'
import { CLIPBOARD_IMAGE_TOO_LARGE_ERROR } from '../../../../../../src/shared/clipboard/clipboard-image'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { waitForRpcClientReconnected } from '../../../../transport/rpc/rpc-client-reconnect-wait'
import type { ConnectionState } from '../../../../transport/connection/connection-state'
import { useMediaPicker } from '../../../../platform/media-picking/media-picker'
import {
  ImageLibraryPermissionError,
  MobileFileTooLargeError,
  pickLibraryWithVideos,
  type MobileImageSource
} from '../../../../platform/media-picking/media-picker-contract'
import {
  NATIVE_CHAT_IMAGE_UPLOAD_RECONNECT_WAIT_MS,
  uploadMobileNativeChatImages,
  type PendingNativeChatImage
} from './mobile-native-chat-image-attachment'
import {
  readMobilePastedImages,
  type MobilePastedImages
} from './mobile-native-chat-composer-paste'
import { useClipboardReader } from '../../../../platform/clipboard/clipboard'
import {
  base64DecodedByteLength,
  AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT
} from '../../../../../../src/shared/agent-session/agent-session-attachments'
import { errorMessage } from '../../../../../../src/shared/errors/error-message'
import {
  fitMobileAgentImages,
  MobileImageCountError
} from '../../../../files/attachments/mobile-agent-image-fit'
import { failToast } from '../../../../components/feedback/fail-toast'

import type { MobileNativeChatFileAttachments } from './use-mobile-native-chat-file-attachments'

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
  readonly attachPickedFile?: MobileNativeChatFileAttachments['attachPickedFile']
  attachmentSessionId?: string | null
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
} {
  const {
    activeHandleRef,
    attachmentSessionId,
    attachPickedFile,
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

  const attachImage = useCallback(
    async (source: MobileImageSource | MobilePastedImages): Promise<void> => {
      const scope = scopeKey
      if (
        !client ||
        !scope ||
        connState !== 'connected' ||
        (!activeHandleRef.current && !structuredNativeChat)
      ) {
        return
      }
      const destination = mobileNativeChatDraftDestination(scope)
      const availableSlots = (): number =>
        AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT -
        countMobileNativeChatDraftImagesWithRecoverableSends(destination.scope) -
        countNativeChatDraftImagesInFlight(destination.scope)
      const attachVideo = source === 'library' && attachmentSessionId ? attachPickedFile : undefined
      if (!attachVideo && availableSlots() < 1) {
        onError?.()
        failToast(
          showToast,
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
      try {
        await uploadMobileNativeChatImages(source, {
          ...(attachVideo
            ? {
                uploadFile: ({ fileName, mime, base64 }) =>
                  attachVideo(
                    {
                      name: fileName,
                      mime: mime ?? 'application/octet-stream',
                      byteLength: base64DecodedByteLength(base64),
                      base64
                    },
                    destination
                  )
              }
            : {}),
          canContinue: () => destination.active,
          client,
          attachmentSessionId,
          getConnectionId: getActiveWorktreeConnectionId,
          waitForReconnect: async () =>
            (await waitForRpcClientReconnected(
              client,
              NATIVE_CHAT_IMAGE_UPLOAD_RECONNECT_WAIT_MS
            )) && destination.active,
          pickImages: (from) => {
            if (typeof from !== 'string') {
              return readMobilePastedImages(from, clipboard)
            }
            return attachVideo ? pickLibraryWithVideos(picker) : picker.pickImages(from)
          },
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
                const draftCount = countMobileNativeChatDraftImagesWithRecoverableSends(
                  destination.scope
                )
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
            uploadedImages.push(image)
          },
          onUploadStart: () => {
            started = true
            attachingCount.current += 1
            setIsAttaching(true)
            onUploadStart?.()
          },
          fitImages: fitMobileAgentImages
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
              countMobileNativeChatDraftImagesWithRecoverableSends(destination.scope) -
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
        const message = errorMessage(uploadError)
        onError?.()
        if (connStateRef.current !== 'connected') {
          failToast(
            showToast,
            translate('chat.useImageUpload.disconnected', 'Attach failed (disconnected)'),
            1500
          )
          return
        }
        if (uploadError instanceof ImageLibraryPermissionError) {
          failToast(
            showToast,
            translate('chat.useImageUpload.permissionDenied', 'Photo permission denied'),
            1500
          )
          return
        }
        if (uploadError instanceof MobileImageCountError) {
          failToast(
            showToast,
            translate(
              'chat.useImageUpload.imageCountLimit',
              'Up to {{max}} images per message. Remove other images or split the screenshot.',
              { max: AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT }
            ),
            3000
          )
          return
        }
        if (uploadError instanceof MobileFileTooLargeError) {
          showToast(mobileFileLimitMessage(uploadError.fileName), 1500)
          return
        }
        if (message === CLIPBOARD_IMAGE_TOO_LARGE_ERROR) {
          failToast(
            showToast,
            translate('chat.useImageUpload.imageTooLarge', 'Image too large to attach'),
            1500
          )
          return
        }
        failToast(showToast, translate('chat.useImageUpload.attachFailed', 'Attach failed'), 1500)
      }
    },
    [
      activeHandleRef,
      attachmentSessionId,
      attachPickedFile,
      client,
      connState,
      getActiveWorktreeConnectionId,
      onUploadStart,
      onError,
      onImagesUploaded,
      clipboard,
      picker,
      scopeKey,
      showToast,
      structuredNativeChat
    ]
  )

  return { attachImage, isAttaching }
}
