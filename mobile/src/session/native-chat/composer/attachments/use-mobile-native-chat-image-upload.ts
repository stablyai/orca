import {
  retryImage,
  IMAGE_RECONNECT_MS,
  releaseLocalImage,
  stageImage,
  type LocalImage
} from './mobile-native-chat-image-retry-cache'
import {
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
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
  cacheFailures?: boolean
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
  retry?: (chip: PendingNativeChatImage) => Promise<void>
  isAttaching: boolean
} {
  const {
    activeHandleRef,
    cacheFailures,
    client,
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
  const owner = useRef<typeof args | null>(args)
  useLayoutEffect(() => {
    owner.current = args
    return () => {
      owner.current = null
    }
  })
  const retry = useCallback((chip: PendingNativeChatImage) => retryImage(chip, owner), [])

  const attachImage = useCallback(
    async (source: MobileImageSource | MobilePastedImages): Promise<void> => {
      const scope = scopeKey
      const online = () =>
        Boolean(
          client &&
          owner.current?.client === client &&
          owner.current.scopeKey === scope &&
          (cacheFailures ? client.getState() : owner.current.connState) === 'connected' &&
          (activeHandleRef.current || structuredNativeChat)
        )
      if (!scope || (!cacheFailures && !online())) {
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
      const staged: (LocalImage | null)[] = []
      let started = false
      const uploadedImages: UploadedNativeChatImage[] = []
      let uploadError: unknown = null
      const reservation = createNativeChatDraftImageReservation(destination)
      try {
        await uploadMobileNativeChatImages(source, {
          canContinue: () => destination.active,
          client,
          online: cacheFailures ? online : undefined,
          stage: cacheFailures
            ? async (image) => {
                const local = await stageImage(image.base64, image.mime ?? 'image/png')
                staged.push(local)
                return local
              }
            : undefined,
          getConnectionId: getActiveWorktreeConnectionId,
          waitForReconnect: async () =>
            !!client &&
            (await waitForRpcClientReconnected(client, IMAGE_RECONNECT_MS)) &&
            destination.active &&
            (!cacheFailures || online()),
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
        for (const local of staged) {
          const { images } = readMobileNativeChatDraftInputs(destination.scope)
          releaseLocalImage(
            local ?? undefined,
            images.some((chip) => chip.local === local)
          )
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
      if (staged.includes(null) && destination.active) {
        showToast(translate('chat.nativeChatImageViewer.saveFailed', "Couldn't save image"), 3000)
      }
      if (uploadError !== null && destination.active) {
        const message = uploadError instanceof Error ? uploadError.message : String(uploadError)
        onError?.()
        if (owner.current?.connState !== 'connected') {
          showToast(
            translate('chat.useImageUpload.disconnected', 'Attach failed (disconnected)'),
            1500
          )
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
        showToast(translate('chat.useImageUpload.attachFailed', 'Attach failed'), 1500)
      }
    },
    [
      activeHandleRef,
      client,
      cacheFailures,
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

  return { attachImage, isAttaching, retry: args.connState === 'connected' ? retry : undefined }
}
