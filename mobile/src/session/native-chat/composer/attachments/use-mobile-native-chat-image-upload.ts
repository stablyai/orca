import {
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs,
  type MobileNativeChatDraftDestination
} from '../drafts/mobile-native-chat-draft-inputs'
import {
  countNativeChatDraftImagesInFlight,
  reserveNativeChatDraftImagesInFlight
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
      updateMobileNativeChatDraftInputs(destination, (inputs) => ({
        ...inputs,
        pending: (inputs.pending ?? 0) + 1
      }))
      let started = false
      const uploadedImages: UploadedNativeChatImage[] = []
      let uploadError: unknown = null
      // Slots this pick holds until it lands; other picks' tiles in flight are counted the same way.
      let reserved = 0
      let releaseReserved = (): void => {}
      try {
        await uploadMobileNativeChatImages(source, {
          canContinue: () => destination.active,
          client,
          getConnectionId: getActiveWorktreeConnectionId,
          pickImages: (from) =>
            typeof from === 'string'
              ? picker.pickImages(from)
              : readMobilePastedImages(from, clipboard),
          // Tiles of another pick still uploading are not in the draft yet, so count them too: two
          // picks must not each pass the limit check and land together over it.
          remainingImageSlots: (buffered) =>
            AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT -
            readMobileNativeChatDraftInputs(destination.scope).images.length -
            buffered -
            countNativeChatDraftImagesInFlight(destination.scope) +
            reserved,
          onImageUploaded: (image) => {
            // These tiles only reach the draft after the whole selection lands, so the next photo's
            // check must still count them or a multi-photo pick can pass it and overshoot the limit.
            uploadedImages.push(image)
            // Another pick sees this tile as pending from now on; stop counting it as only ours.
            reserved = Math.max(0, reserved - 1)
            releaseReserved()
            return false
          },
          onUploadStart: () => {
            started = true
            reserved = AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT
            releaseReserved = reserveNativeChatDraftImagesInFlight(destination.scope, reserved)
            attachingCount.current += 1
            setIsAttaching(true)
            onUploadStart?.()
          },
          fitImages: fitMobileAgentImages
        })
      } catch (error) {
        uploadError = error
      } finally {
        // Every tile this pick held, whether it landed, failed or never started.
        releaseReserved()
        if (started) {
          attachingCount.current -= 1
          if (attachingCount.current === 0) {
            setIsAttaching(false)
          }
        }
      }
      // Each tile reached the draft as it finished; read the moved draft once more so a tile that
      // outlived a destination switch is not counted twice.
      if (uploadedImages.length > 0) {
        onImagesUploaded(destination, uploadedImages)
      }
      updateMobileNativeChatDraftInputs(destination, (inputs) => ({
        ...inputs,
        pending: Math.max(0, (inputs.pending ?? 0) - 1)
      }))
      if (uploadError !== null && destination.active) {
        const message = uploadError instanceof Error ? uploadError.message : String(uploadError)
        onError?.()
        if (connStateRef.current !== 'connected') {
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
