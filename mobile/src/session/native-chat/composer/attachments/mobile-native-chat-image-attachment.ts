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

export type UploadNativeChatImagesDeps<S = MobileImageSource> = {
  readonly canContinue?: () => boolean
  readonly client: MobileClipboardImageRpcSender
  readonly getConnectionId: () => Promise<string | null>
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
  readonly fitImages?: (image: PickedMobileImage, maxImages: number) => Promise<PickedMobileImage[]>
  /**
   * Read the current draft again after uploading in case another picker finished first.
   * `buffered` counts this selection's tiles that a caller publishes only after the run.
   */
  readonly remainingImageSlots?: (buffered: number) => number
  /** Retains each completed upload, tile by tile, if a later image in the same selection fails.
   *  Return false when the caller has not published the tile to the draft yet. */
  readonly onImageUploaded?: (image: Omit<PendingNativeChatImage, 'id'>) => boolean | void
}

// Upload without pasting: chat holds composer chips until submit so visible attachments cannot diverge from agent input.
export async function uploadMobileNativeChatImages<S>(
  source: S,
  {
    client,
    canContinue,
    getConnectionId,
    pickImages,
    onUploadStart,
    fitImage,
    fitImages,
    remainingImageSlots,
    onImageUploaded
  }: UploadNativeChatImagesDeps<S>
): Promise<Omit<PendingNativeChatImage, 'id'>[]> {
  const picked = await pickImages(source)
  const uploaded: Omit<PendingNativeChatImage, 'id'>[] = []
  // Tiles a caller holds back from the draft until the whole selection lands are still ours to spend.
  let buffered = 0
  const slots = (): number =>
    Math.min(
      AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT - uploaded.length,
      remainingImageSlots?.(buffered) ?? Infinity
    )
  let connectionId: string | null = null
  if (canContinue?.() === false) {
    return uploaded
  }
  for await (const pickedImage of picked) {
    if (canContinue?.() === false) {
      break
    }
    if (uploaded.length === 0) {
      onUploadStart?.()
      connectionId = await getConnectionId()
    }
    if (canContinue?.() === false) {
      break
    }
    if (slots() < 1) {
      throw new MobileImageCountError()
    }
    const fitted =
      fitImages !== undefined
        ? await fitImages(pickedImage, slots())
        : [fitImage ? await fitImage(pickedImage) : pickedImage]
    if (fitted.length > slots()) {
      throw new MobileImageCountError()
    }
    for (const image of fitted) {
      if (canContinue?.() === false) {
        return uploaded
      }
      if (slots() < 1) {
        throw new MobileImageCountError()
      }
      const path = await saveMobileClipboardImageAsTempFile(client, image.base64, { connectionId })
      const previewUri = image.uri ?? `data:image/png;base64,${image.base64}`
      // Another picker can fill the last slot while this tile is saving; recheck before publishing.
      if (slots() < 1) {
        throw new MobileImageCountError()
      }
      const result = {
        path,
        previewUri
      }
      uploaded.push(result)
      // Per tile, not per pick: a tall screenshot's tiles must reach the draft one by one so a
      // later failure still keeps the tiles already uploaded. A caller that publishes later counts it.
      if (onImageUploaded?.(result) === false) {
        buffered += 1
      }
    }
    if (canContinue?.() === false) {
      break
    }
  }
  return uploaded
}
