import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '../../../../../../src/shared/agent-session/agent-session-attachments'
import { MobileImageCountError } from '../../../../files/attachments/mobile-agent-image-fit'
import { saveMobileClipboardImageAsTempFile } from '../../../../files/attachments/mobile-clipboard-image'
import type { MobileClipboardImageRpcSender } from '../../../../files/attachments/mobile-clipboard-image-operations'
// Keep picker dependencies type-only so this upload module stays free of Expo/React Native at runtime.
import type {
  MobileImageSource,
  PickedMobileImage
} from '../../../../platform/media-picking/media-picker-contract'

export type PendingNativeChatImageUploadState =
  | 'uploaded'
  | 'uploading'
  | 'waiting'
  | 'failed'
  | 'missing'

// path belongs to the host for sending; previewUri belongs to the phone for display.
export type PendingNativeChatImage = {
  readonly id: string
  readonly path: string
  readonly previewUri: string
  /** The phone's own copy, kept until the host has the image and the message is sent. */
  readonly cacheId?: string
  /** False when that copy lives only in page memory (a shell without the device store). */
  readonly durable?: boolean
  readonly uploadState?: PendingNativeChatImageUploadState
}

export function effectivePendingNativeChatImageUploadState(
  image: Pick<PendingNativeChatImage, 'path' | 'uploadState'>
): PendingNativeChatImageUploadState {
  return image.uploadState ?? (image.path ? 'uploaded' : 'uploading')
}

export function isPendingNativeChatImageReadyToSend(
  image: Pick<PendingNativeChatImage, 'path' | 'uploadState'>
): boolean {
  return image.path !== '' && effectivePendingNativeChatImageUploadState(image) === 'uploaded'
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
  /** Null only with `storeImage`, which then owns every host call. */
  readonly client: MobileClipboardImageRpcSender | null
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
  /** Replaces the direct host upload (and its connection lookup) with the caller's own store step. */
  readonly storeImage?: (image: PickedMobileImage) => Promise<Omit<PendingNativeChatImage, 'id'>>
  /** Drops what `storeImage` kept for an image that then never reached the draft. */
  readonly discardStored?: (image: Omit<PendingNativeChatImage, 'id'>) => void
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
    reserveImageSlots,
    onImageUploaded,
    storeImage,
    discardStored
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
  let connectionId: string | null = null
  let uploadStarted = false
  const store =
    storeImage ??
    (client
      ? async (image: PickedMobileImage) => ({
          path: await saveMobileClipboardImageAsTempFile(client, image.base64, { connectionId }),
          previewUri: image.uri ?? `data:${image.mime ?? 'image/png'};base64,${image.base64}`
        })
      : null)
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
      connectionId = storeImage ? null : await getConnectionId()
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
        if (!store) {
          throw new Error('disconnected')
        }
        const result = await store(image)
        if (canContinue?.() === false) {
          discardStored?.(result)
          return uploaded
        }
        // Another picker or destination redirect can fill the last slot while saving; recheck before publishing.
        if (hold ? !hold.confirmTile() : slots() < 1) {
          discardStored?.(result)
          throw new MobileImageCountError()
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

export type CachedNativeChatImageUpload =
  | { readonly status: 'uploaded'; readonly path: string }
  | { readonly status: 'missing' }
  /** The cache could not be read right now (locked store); nothing was lost. */
  | { readonly status: 'unavailable' }
  /** The connection dropped; the image waits for the next one. */
  | { readonly status: 'waiting' }
  | { readonly status: 'failed' }

export const CACHED_IMAGE_UPLOAD_RETRY_MS = 1500

/** Uploads one locally cached image; a transient failure while still connected retries once. */
export async function uploadCachedNativeChatImage(
  cacheId: string,
  deps: {
    readonly client: MobileClipboardImageRpcSender
    readonly getConnectionId: () => Promise<string | null>
    readonly isConnected: () => boolean
    readonly readCache: (
      cacheId: string
    ) => Promise<{ status: 'ok'; base64: string } | { status: 'missing' | 'unavailable' }>
    readonly canContinue?: () => boolean
    readonly sleep?: (ms: number) => Promise<void>
    /** The fitted bytes still in hand from the pick, so the first attempt skips a cache read. */
    readonly base64?: string
    readonly retry?: boolean
  }
): Promise<CachedNativeChatImageUpload> {
  let base64 = deps.base64
  if (base64 === undefined) {
    const read = await deps.readCache(cacheId)
    if (read.status !== 'ok') {
      return { status: read.status }
    }
    base64 = read.base64
  }
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  for (let attempt = 0; ; attempt += 1) {
    try {
      const connectionId = await deps.getConnectionId()
      // Nothing failed: the chat it was for went away while the connection was looked up.
      if (deps.canContinue?.() === false) {
        return { status: 'waiting' }
      }
      return {
        status: 'uploaded',
        path: await saveMobileClipboardImageAsTempFile(deps.client, base64, { connectionId })
      }
    } catch {
      if (!deps.isConnected()) {
        return { status: 'waiting' }
      }
      if (attempt > 0 || deps.retry === false) {
        return { status: 'failed' }
      }
    }
    await sleep(CACHED_IMAGE_UPLOAD_RETRY_MS)
    if (!deps.isConnected()) {
      return { status: 'waiting' }
    }
    if (deps.canContinue?.() === false) {
      return { status: 'failed' }
    }
  }
}
