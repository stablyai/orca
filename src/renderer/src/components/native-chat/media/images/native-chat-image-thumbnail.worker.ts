import {
  computeThumbnailDrawPlan,
  drawAndEncodeThumbnailPlan,
  shouldContainCoverThumbnail,
  type ThumbnailGeometry
} from './native-chat-image-thumbnail-codec'

export type ThumbnailHashJob = { src: string }
export type ThumbnailDrawJob = { blob: Blob; geometry: ThumbnailGeometry }
/** A null `thumbnail` means the original is shown. */
export type ThumbnailDrawResult = { thumbnail: Blob | null; contain: boolean }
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

async function draw({ blob, geometry }: ThumbnailDrawJob): Promise<ThumbnailDrawResult> {
  const bitmap = await createImageBitmap(blob)
  const { width, height } = bitmap
  const contain =
    geometry.crop !== 'contain' &&
    shouldContainCoverThumbnail(width, height, geometry.targetWidth, geometry.targetHeight)
  const plan = computeThumbnailDrawPlan(width, height, geometry)
  if (!plan) {
    bitmap.close()
    return { thumbnail: null, contain }
  }
  return { thumbnail: await drawAndEncodeThumbnailPlan(bitmap, plan, geometry.inline), contain }
}

self.onmessage = async ({ data: { id, job } }: MessageEvent<ThumbnailWorkerRequest>) => {
  const result = await ('src' in job ? hash(job) : draw(job)).catch(() => null)
  self.postMessage({ id, result } satisfies ThumbnailWorkerResponse)
}
