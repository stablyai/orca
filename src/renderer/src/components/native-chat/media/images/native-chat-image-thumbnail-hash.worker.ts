type ThumbnailHashRequest = { id: number; src: string }
type ThumbnailHashResponse = { id: number; hex: string | null }

const encoder = new TextEncoder()

self.onmessage = async ({ data }: MessageEvent<ThumbnailHashRequest>) => {
  try {
    const digest = await crypto.subtle.digest('SHA-256', encoder.encode(data.src))
    let hex = ''
    for (const byte of new Uint8Array(digest)) {
      hex += byte.toString(16).padStart(2, '0')
    }
    self.postMessage({ id: data.id, hex } satisfies ThumbnailHashResponse)
  } catch {
    self.postMessage({ id: data.id, hex: null } satisfies ThumbnailHashResponse)
  }
}
