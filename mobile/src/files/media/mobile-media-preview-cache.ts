import { playableBrowserMediaMimeType } from '../../../../src/shared/file-preview/media-mime-types'
import type { MobileMediaSink } from './mobile-file-media-download'

export function createMobileMediaSink(_relativePath: string, mimeType: string): MobileMediaSink {
  let parts: Uint8Array<ArrayBuffer>[] = []
  let uri: string | null = null
  const blobType = playableBrowserMediaMimeType(mimeType)
  return {
    append: (bytes) => {
      parts.push(new Uint8Array(bytes))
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
