import { detectImageFileExtension } from '../../../../../../src/shared/file-content/image-file-signature'
import { createNonSecureContextUuid } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import { decodeBase64Bytes } from '../../../../transport/encryption/base64-byte-codec'
import { uploadMobileAgentSessionAttachment } from '../../../../files/attachments/mobile-agent-session-attachment-upload'
import {
  AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT,
  agentSessionPastedImageName,
  base64DecodedByteLength
} from '../../../../../../src/shared/agent-session/agent-session-attachments'
import { MobileImageCountError } from '../../../../files/attachments/mobile-agent-image-fit'
import {
  normalizeMobileClipboardImageBase64,
  saveMobileClipboardImageAsTempFile,
  withMobileImageUploadRetry
} from '../../../../files/attachments/mobile-clipboard-image'
import { uploadMobileTerminalFile } from '../../../../files/attachments/mobile-terminal-file-upload'
import { inMemoryBase64Chunks } from '../../../../platform/media-picking/picked-file-base64-chunks'
import type { MobileClipboardImageRpcSender } from '../../../../files/attachments/mobile-clipboard-image-operations'
// Keep picker dependencies type-only so this upload module stays free of Expo/React Native at runtime.
import type {
  MobileImageSource,
  PickedMobileFile,
  PickedMobileImage
} from '../../../../platform/media-picking/media-picker-contract'

// Covers a Wi-Fi to cellular handoff or relay redial; a longer outage still ends the pick with the images already uploaded.
export const NATIVE_CHAT_IMAGE_UPLOAD_RECONNECT_WAIT_MS = 20_000

const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/svg+xml': 'svg'
}

// Stored under a real name and extension so the host and the chat can tell what the file is.
function pickedImageFile(image: PickedMobileImage): PickedMobileFile {
  const mime = image.mime ?? 'image/png'
  return {
    name: image.fileName ?? `image.${IMAGE_EXTENSIONS[mime] ?? 'png'}`,
    mime,
    byteLength: base64DecodedByteLength(image.base64),
    chunks: () => inMemoryBase64Chunks(image.base64),
    ...(image.fileName ? {} : { generatedName: true })
  }
}

// path belongs to the host for sending; previewUri belongs to the phone for display.
export type PendingNativeChatImage = {
  readonly id: string
  readonly path: string
  readonly previewUri: string
  /** Set only while the file is still uploading; such a chip is never sent or saved. */
  readonly upload?: NativeChatImageUpload
}

export type NativeChatImageUpload = {
  readonly name: string
  readonly mime: string
  readonly byteLength: number
  readonly sentBytes: number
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

export async function saveMobileChatImage(
  client: MobileClipboardImageRpcSender,
  image: string,
  args: {
    attachmentSessionId?: string | null
    connectionId: string | null
    waitForReconnect?: () => Promise<boolean>
    /** Stored under its own name and streamed to a local host when no chat session owns the upload. */
    file?: PickedMobileFile
  }
): Promise<string> {
  const { attachmentSessionId: sessionId, connectionId, waitForReconnect, file } = args
  if (!sessionId) {
    return file
      ? uploadMobileTerminalFile(client, file, { connectionId, waitForReconnect })
      : saveMobileClipboardImageAsTempFile(client, image, { connectionId, waitForReconnect })
  }
  const content = normalizeMobileClipboardImageBase64(image)
  const base64 = content.padEnd(Math.ceil(content.length / 4) * 4, '=')
  const extension = detectImageFileExtension(decodeBase64Bytes(base64.slice(0, 64)))
  const id = createNonSecureContextUuid()
  const name = agentSessionPastedImageName(Date.now(), id, extension)
  let retryAbort: (() => Promise<unknown>) | undefined
  return withMobileImageUploadRetry(async () => {
    // A suspended client couldn't free its upload slot until the connection came back.
    if (retryAbort) {
      await retryAbort().catch(() => {})
      retryAbort = undefined
    }
    const uploaded = await uploadMobileAgentSessionAttachment(
      client,
      { sessionId, name, base64, pasteId: id },
      (abort) => {
        retryAbort = abort
      }
    )
    return uploaded.path
  }, waitForReconnect)
}

export type UploadNativeChatImagesDeps<S = MobileImageSource> = {
  readonly canContinue?: () => boolean
  readonly client: MobileClipboardImageRpcSender
  readonly attachmentSessionId?: string | null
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
    attachmentSessionId,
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
  let connectionId: string | null = null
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
      // Structured uploads belong to the chat host, even for a worktree with a nested SSH target.
      if (!attachmentSessionId) {
        connectionId = await getConnectionId()
      }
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
        const path = await saveMobileChatImage(client, image.base64, {
          attachmentSessionId,
          file: pickedImageFile(image),
          connectionId,
          waitForReconnect
        })
        if (canContinue?.() === false) {
          return uploaded
        }
        const previewUri = image.uri ?? `data:${image.mime ?? 'image/png'};base64,${image.base64}`
        // Another picker or destination redirect can fill the last slot while saving; recheck before publishing.
        if (hold ? !hold.confirmTile() : slots() < 1) {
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
