import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../src/shared/agent-session/agent-session-attachments'
import {
  detectImageFileExtension,
  detectImageFileSignature,
  IMAGE_SIGNATURE_BYTES
} from '../../../../src/shared/file-content/image-file-signature'
import { tiffFirstPage } from '../../../../src/shared/file-content/agent-image-container-structure'
import { isAgentConvertibleImagePath } from '../../../../src/shared/native-chat/input/composer/agent-inline-image-types'
import type { PickedMobileFile } from '../../platform/media-picking/media-picker-contract'
import { decodeBase64Bytes, encodeBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import { fitMobileAgentImageBase64 } from './mobile-agent-image-fit'

async function readWhole(
  bytes: AsyncIterable<Uint8Array>,
  byteLength: number
): Promise<Uint8Array> {
  const whole = new Uint8Array(byteLength)
  let offset = 0
  for await (const chunk of bytes) {
    if (offset + chunk.byteLength > byteLength) {
      throw new Error('the picked file is longer than it declared')
    }
    whole.set(chunk, offset)
    offset += chunk.byteLength
  }
  return whole.subarray(0, offset)
}

function heldFile(name: string, mime: string, bytes: Uint8Array): PickedMobileFile {
  return {
    name,
    mime,
    byteLength: bytes.byteLength,
    async *readBytes() {
      yield bytes
    }
  }
}

/** A HEIC/HEIF/TIFF picked from Files becomes a JPEG when this WebView decodes it; otherwise it goes as
 *  picked. Only images small enough to hold whole are converted; larger ones stream as picked. */
export async function agentReadablePickedFile(file: PickedMobileFile): Promise<PickedMobileFile> {
  if (
    !isAgentConvertibleImagePath(file.name) ||
    file.byteLength > AGENT_SESSION_ATTACHMENT_MAX_BYTES
  ) {
    return file
  }
  const whole = await readWhole(file.readBytes(), file.byteLength)
  const asPicked = heldFile(file.name, file.mime, whole)
  // One JPEG would drop a scan's later pages, so such a TIFF goes as picked.
  if (detectImageFileExtension(whole.subarray(0, 12)) === 'tiff') {
    const view = new DataView(whole.buffer, whole.byteOffset, whole.byteLength)
    if (tiffFirstPage(view)?.severalPages !== false) {
      return asPicked
    }
  }
  try {
    const fitted = decodeBase64Bytes(
      await fitMobileAgentImageBase64(encodeBase64Bytes(whole), file.mime)
    )
    // A fitting image comes back as its own bytes, so they name the result, not the conversion.
    const format = detectImageFileSignature(fitted.subarray(0, IMAGE_SIGNATURE_BYTES))
    return format
      ? heldFile(
          `${file.name.replace(/\.[^.]+$/, '')}.${format.extension}`,
          format.mimeType,
          fitted
        )
      : asPicked
  } catch {
    return asPicked
  }
}
