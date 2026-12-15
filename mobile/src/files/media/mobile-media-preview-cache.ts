import { playableBrowserMediaMimeType } from '../../../../src/shared/file-preview/media-mime-types'
import type { MobileMediaSink } from './mobile-file-media-download'

export function createMobileMediaSink(_relativePath: string, mimeType: string): MobileMediaSink {
  let parts: Uint8Array<ArrayBuffer>[] = []
  let uri: string | null = null
  const blobType = playableBrowserMediaMimeType(mimeType)
  return {
    append: (bytes) => {
      // Reuse standalone ArrayBuffer views directly instead of copying every chunk a second time.
      parts.push(
        bytes.buffer instanceof ArrayBuffer &&
          bytes.byteOffset === 0 &&
          bytes.byteLength === bytes.buffer.byteLength
          ? new Uint8Array(bytes.buffer, 0, bytes.byteLength)
          : new Uint8Array(bytes)
      )
    },
    finish: () => {
      uri = URL.createObjectURL(new Blob(parts, { type: blobType }))
      parts = []
      return uri
    },
    dispose: () => {
      if (uri) {
        URL.revokeObjectURL(uri)
        uri = null
      }
      parts = []
    }
  }
}
