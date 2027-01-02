import { useMemo } from 'react'
import {
  AGENT_SESSION_ATTACHMENT_CHUNK_BYTES,
  agentSessionAttachmentAppends,
  base64DecodedByteLength
} from '#shared/agent-session/agent-session-attachments'
import { CLIPBOARD_IMAGE_MAX_SOURCE_BYTES } from '#shared/clipboard/clipboard-image'
import { readRasterImageDataUri } from '#shared/file-preview/image-data-uri'
import { isKnownRasterImageMimeType } from '#shared/file-preview/raster-image-preview-limits'
import { isSvgFilePath } from '#shared/file-preview/svg-document'
import { encodeBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import type {
  BridgeImageOperation,
  BridgeImageRunParams
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-image-verbs'
import {
  NativeVerbError,
  useNativeVerbs,
  type NativeVerbReason,
  type NativeVerbs
} from '../../mobile-web-shell/bridge/native-capabilities/use-native-verbs'
import {
  ImageActionRefusedError,
  type ImageAction,
  type ImageActionRefusal,
  type ImageActionsFor
} from './image-actions-contract'

// Same 512 KiB base64 chunks as attachment uploads: whole four-character groups keep each chunk canonical and its offset exact.
async function stageInChunks(verbs: NativeVerbs, unpadded: string): Promise<number> {
  // Browsers draw unpadded data URIs, but the shell takes only canonical base64.
  const base64 = unpadded.padEnd(Math.ceil(unpadded.length / 4) * 4, '=')
  for (const chunk of agentSessionAttachmentAppends(base64)) {
    await verbs.stageImage(chunk.offset, chunk.contentBase64)
  }
  return base64DecodedByteLength(base64)
}

const REFUSALS: Partial<Record<NativeVerbReason, ImageActionRefusal>> = {
  native_image_permission_denied: 'photos-access-denied',
  native_media_too_large: 'too-large'
}

function refusal(error: unknown): unknown {
  const reason = error instanceof NativeVerbError ? REFUSALS[error.reason] : undefined
  return reason && error instanceof Error
    ? new ImageActionRefusedError(reason, error.message)
    : error
}

// Reads only the header, so opening a large image does not copy its payload before a tap.
function isRasterDataUri(uri: string): boolean {
  const mime = /^data:([^;,]+);base64,/i.exec(uri.slice(0, 256))?.[1]
  return isKnownRasterImageMimeType(mime)
}

// The phone cannot save an SVG; drop the ones the URL names before offering actions that would fail.
function isWebRaster(uri: string): boolean {
  if (!/^https:/i.test(uri.slice(0, 6))) {
    return false
  }
  try {
    const url = new URL(uri)
    return url.protocol === 'https:' && !isSvgFilePath(url.pathname)
  } catch {
    return false
  }
}

// The shell stages one image at a time, so every action in this document waits for the one before it, even from a closed viewer.
let previous: Promise<unknown> = Promise.resolve()

// Stage the viewer's verified Blob a chunk at a time, without building a second full-size image.
async function stageBlob(verbs: NativeVerbs, image: Blob): Promise<BridgeImageRunParams['source']> {
  for (let offset = 0; offset < image.size; offset += AGENT_SESSION_ATTACHMENT_CHUNK_BYTES) {
    const chunk = image.slice(offset, offset + AGENT_SESSION_ATTACHMENT_CHUNK_BYTES)
    await verbs.stageImage(offset, encodeBase64Bytes(new Uint8Array(await chunk.arrayBuffer())))
  }
  return { kind: 'staged', mime: image.type, byteLength: image.size }
}

function imageAction(verbs: NativeVerbs, image: string | Blob): ImageAction | null {
  const inline = typeof image === 'string' && isRasterDataUri(image)
  if (
    typeof image === 'string'
      ? !inline && !isWebRaster(image)
      : !isKnownRasterImageMimeType(image.type) ||
        !image.size ||
        image.size > CLIPBOARD_IMAGE_MAX_SOURCE_BYTES
  ) {
    return null
  }
  const prepare = async (): Promise<BridgeImageRunParams['source']> => {
    if (typeof image !== 'string') {
      return stageBlob(verbs, image)
    }
    if (!inline) {
      return { kind: 'url', url: image }
    }
    const data = readRasterImageDataUri(image)
    if (!data) {
      throw new Error('the image has no bytes')
    }
    return {
      kind: 'staged',
      mime: data.mimeType,
      byteLength: await stageInChunks(verbs, data.base64)
    }
  }
  const act = async (operation: BridgeImageOperation) => {
    try {
      await verbs.runImageAction({ operation, source: await prepare() })
    } catch (error) {
      throw refusal(error)
    }
  }
  return (operation) => {
    const next = previous.then(() => act(operation))
    previous = next.catch(() => {})
    return next
  }
}

// Older shells lack native.image.act, so callers get null and offer no image actions.
export function useImageActions(): ImageActionsFor | null {
  const verbs = useNativeVerbs()
  return useMemo(
    () => (verbs.canActOnImages ? (image: string | Blob) => imageAction(verbs, image) : null),
    [verbs]
  )
}
