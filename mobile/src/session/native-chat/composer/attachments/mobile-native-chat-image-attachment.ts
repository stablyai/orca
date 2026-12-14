import type { LocalImage } from './mobile-native-chat-image-retry-cache'
import { isLogicalClientCutoverError } from '../../../../transport/connection/logical-client-cutover-error'
import { isLogicalClientSuspendedError } from '../../../../transport/connection/logical-client-suspended-error'
import { isRpcDeliveryUnknown } from '../../../../transport/rpc/rpc-delivery-ambiguity'
import { countNativeChatDraftImagesInFlight } from '../drafts/mobile-native-chat-draft-image-reservations'
import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '../../../../../../src/shared/agent-session/agent-session-attachments'
import { MobileImageCountError } from '../../../../files/attachments/mobile-agent-image-fit'
import { saveMobileClipboardImageAsTempFile } from '../../../../files/attachments/mobile-clipboard-image'
import type { MobileClipboardImageRpcSender } from '../../../../files/attachments/mobile-clipboard-image-operations'
// Keep picker dependencies type-only so this upload module stays free of Expo/React Native at runtime.
import type {
  MobileImageSource,
  PickedMobileImage
} from '../../../../platform/media-picking/media-picker-contract'

// path belongs to the host for sending; previewUri belongs to the phone for display.
export type PendingNativeChatImage = {
  readonly id: string
  readonly path: string
  readonly previewUri: string
  readonly local?: LocalImage
}

export function draftImagesBlocked(
  scope: string | null,
  inputs: { pending?: number; images: readonly PendingNativeChatImage[] }
) {
  return Boolean(
    inputs.pending ||
    countNativeChatDraftImagesInFlight(scope) ||
    inputs.images.some((image) => image.local || !image.path)
  )
}

export function appendPendingNativeChatImages(
  current: readonly PendingNativeChatImage[],
  uploaded: readonly Omit<PendingNativeChatImage, 'id'>[],
  idCounter: { current: number }
): PendingNativeChatImage[] {
  return [
    ...current,
    ...uploaded.map((image) => {
      idCounter.current += 1
      return { id: `img-${idCounter.current}`, ...image }
    })
  ]
}

export type ImageSlotHold = {
  /** Re-checks capacity after saving a tile (e.g. if the draft moved) before publishing it. */
  readonly confirmTile: () => boolean
  /** Releases any held slots from this batch that were not confirmed. */
  readonly releaseUnconfirmed: () => void
}

export type UploadNativeChatImagesDeps<S = MobileImageSource> = {
  readonly canContinue?: () => boolean
  readonly client: MobileClipboardImageRpcSender | null
  readonly online?: () => boolean
  readonly stage?: (image: PickedMobileImage) => Promise<LocalImage | null>
  readonly getConnectionId: () => Promise<string | null>
  /** Holds an upload a network switch interrupted until the connection is back, so the rest of the pick still lands. */
  readonly waitForReconnect?: () => Promise<boolean>
  readonly pickImages: (
    source: S
  ) =>
    | Iterable<PickedMobileImage>
    | AsyncIterable<PickedMobileImage>
    | Promise<Iterable<PickedMobileImage> | AsyncIterable<PickedMobileImage>>
  readonly onUploadStart?: () => void
  /** Injected so this module stays free of Expo/React Native at runtime. */
  readonly fitImage?: (image: PickedMobileImage) => Promise<PickedMobileImage>
  /** Splits a tall screenshot into the tiles an agent can still read; falls back to `fitImage`. */
  readonly fitImages?: (
    image: PickedMobileImage,
    maxImages: number,
    canContinue?: () => boolean
  ) => Promise<PickedMobileImage[]>
  /**
   * Read the current draft again after uploading in case another picker finished first.
   * `buffered` counts this selection's tiles that a caller publishes only after the run.
   */
  readonly remainingImageSlots?: (buffered: number) => number
  /** Atomically reserves slots for a fitted photo's tiles across overlapping picks. */
  readonly reserveImageSlots?: (count: number) => ImageSlotHold | null
  /** Retains each completed upload, tile by tile, if a later image in the same selection fails.
   *  Return false when the caller has not published the tile to the draft yet. */
  readonly onImageUploaded?: (image: Omit<PendingNativeChatImage, 'id'>) => boolean | void
}

// Upload without pasting: chat holds composer chips until submit so visible attachments cannot diverge from agent input.
export async function uploadMobileNativeChatImages<S>(
  source: S,
  {
    client,
    online,
    stage,
    canContinue,
    getConnectionId,
    waitForReconnect,
    pickImages,
    onUploadStart,
    fitImage,
    fitImages,
    remainingImageSlots,
    reserveImageSlots,
    onImageUploaded
  }: UploadNativeChatImagesDeps<S>
): Promise<Omit<PendingNativeChatImage, 'id'>[]> {
  const uploaded: Omit<PendingNativeChatImage, 'id'>[] = []
  // Tiles a caller holds back from the draft until the whole selection lands are still ours to spend.
  let buffered = 0
  const slots = (): number =>
    Math.min(
      AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT - uploaded.length,
      remainingImageSlots?.(buffered) ?? Infinity
    )
  let connectionId: string | null | undefined
  let interrupted = false
  let uploadStarted = false
  if (canContinue?.() === false) {
    return uploaded
  }
  if (slots() < 1) {
    throw new MobileImageCountError()
  }
  const picked = await pickImages(source)
  if (canContinue?.() === false) {
    return uploaded
  }
  for await (const pickedImage of picked) {
    if (canContinue?.() === false) {
      break
    }
    if (!uploadStarted) {
      uploadStarted = true
      onUploadStart?.()
    }
    if (canContinue?.() === false) {
      break
    }
    if (slots() < 1) {
      throw new MobileImageCountError()
    }
    const fitted =
      fitImages !== undefined
        ? await fitImages(pickedImage, slots(), canContinue)
        : [fitImage ? await fitImage(pickedImage) : pickedImage]
    if (canContinue?.() === false || fitted.length === 0) {
      break
    }
    if (fitted.length > slots()) {
      throw new MobileImageCountError()
    }
    const hold = reserveImageSlots ? reserveImageSlots(fitted.length) : null
    if (reserveImageSlots && hold === null) {
      throw new MobileImageCountError()
    }
    try {
      for (const image of fitted) {
        if (canContinue?.() === false) {
          return uploaded
        }
        if (!hold && slots() < 1) {
          throw new MobileImageCountError()
        }
        let path = ''
        if (!interrupted && client && online?.() !== false) {
          try {
            if (connectionId === undefined) {
              connectionId = await getConnectionId()
            }
            if (canContinue?.() === false) {
              return uploaded
            }
            if (online?.() !== false) {
              path = await saveMobileClipboardImageAsTempFile(client, image.base64, {
                connectionId,
                waitForReconnect
              })
            }
          } catch (error) {
            if (
              !stage ||
              (online?.() !== false &&
                !isLogicalClientCutoverError(error) &&
                !isLogicalClientSuspendedError(error) &&
                !isRpcDeliveryUnknown(error))
            ) {
              throw error
            }
          }
        }
        if (canContinue?.() === false) {
          return uploaded
        }
        interrupted = !path
        const local = interrupted ? await stage?.(image) : undefined
        if (canContinue?.() === false) {
          return uploaded
        }
        if (!path && !local) {
          continue
        }
        if (hold ? !hold.confirmTile() : slots() < 1) {
          throw new MobileImageCountError()
        }
        const result = local
          ? { path, previewUri: '', local }
          : {
              path,
              previewUri: image.uri ?? `data:${image.mime ?? 'image/png'};base64,${image.base64}`
            }
        uploaded.push(result)
        // Per tile, not per pick: a tall screenshot's tiles must reach the draft one by one so a
        // later failure still keeps the tiles already uploaded. A caller that publishes later counts it.
        if (onImageUploaded?.(result) === false) {
          buffered += 1
        }
      }
    } finally {
      hold?.releaseUnconfirmed()
    }
    if (canContinue?.() === false) {
      break
    }
    if (pickedImage.hasMore && slots() < 1) {
      throw new MobileImageCountError()
    }
  }
  return uploaded
}
