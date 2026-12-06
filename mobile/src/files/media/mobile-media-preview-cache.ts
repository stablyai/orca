import type { MobileMediaSink } from './mobile-file-media-download'

// Chromium/Android WebView rejects video/quicktime blobs even when the .mov holds H.264/AAC.
function playableBlobMimeType(mimeType: string): string {
  if (mimeType !== 'video/quicktime' || typeof document === 'undefined') {
    return mimeType
  }
  const probe = document.createElement('video')
  if (typeof probe.canPlayType !== 'function') {
    return mimeType
  }
  return probe.canPlayType('video/quicktime') === '' && probe.canPlayType('video/mp4') !== ''
    ? 'video/mp4'
    : mimeType
}

export function createMobileMediaSink(_relativePath: string, mimeType: string): MobileMediaSink {
  let parts: Uint8Array<ArrayBuffer>[] = []
  let uri: string | null = null
  const blobType = playableBlobMimeType(mimeType)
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
