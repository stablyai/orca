import {
  drawThumbnail,
  type ThumbnailDrawResult,
  type ThumbnailGeometry
} from './native-chat-image-thumbnail-codec'

export type ThumbnailHashJob = { src: string }
export type ThumbnailDrawJob = { blob: Blob; geometry: ThumbnailGeometry }
export type ThumbnailWorkerRequest = { id: number; job: ThumbnailHashJob | ThumbnailDrawJob }
/** A null `result` means the job failed. */
export type ThumbnailWorkerResponse = { id: number; result: string | ThumbnailDrawResult | null }

const encoder = new TextEncoder()

async function hash({ src }: ThumbnailHashJob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(src))
  let hex = ''
  for (const byte of new Uint8Array(digest)) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

self.onmessage = async ({ data: { id, job } }: MessageEvent<ThumbnailWorkerRequest>) => {
  const result = await ('src' in job ? hash(job) : drawThumbnail(job.blob, job.geometry)).catch(
    () => null
  )
  self.postMessage({ id, result } satisfies ThumbnailWorkerResponse)
}
