import { createHash } from 'node:crypto'
import { decryptWeComFile } from './wecom-crypto'
import { WECOM_WS_CMD } from './wecom-protocol'
import { WeComApiError } from './wecom-transport'

const CHUNK_SIZE = 512 * 1024
const MAX_CHUNKS = 100

export type WeComTrackedSender = (
  cmd: string,
  body: Record<string, unknown>
) => Promise<Record<string, unknown>>

export async function uploadWeComMedia(
  sendTracked: WeComTrackedSender,
  data: Buffer,
  type: 'image' | 'file' | 'voice' | 'video',
  filename: string,
  isClosed: () => boolean
): Promise<string> {
  const totalChunks = Math.max(1, Math.ceil(data.length / CHUNK_SIZE))
  if (totalChunks > MAX_CHUNKS) {
    throw new Error(`WeCom media too large: ${totalChunks} chunks (max ${MAX_CHUNKS})`)
  }
  const md5 = createHash('md5').update(data).digest('hex')
  const initRes = await sendTracked(WECOM_WS_CMD.UPLOAD_MEDIA_INIT, {
    type,
    filename,
    total_size: data.length,
    total_chunks: totalChunks,
    md5
  })
  const uploadId = initRes.upload_id
  if (typeof uploadId !== 'string' || !uploadId) {
    throw new WeComApiError('WeCom upload init returned no upload_id')
  }

  const limit = totalChunks <= 4 ? 4 : totalChunks <= 10 ? 3 : 2
  let nextChunk = 0
  let failed: unknown = null
  const worker = async (): Promise<void> => {
    while (!failed && nextChunk < totalChunks) {
      const index = nextChunk
      nextChunk += 1
      const chunk = data.subarray(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE).toString('base64')
      for (let attempt = 0; ; attempt += 1) {
        try {
          await sendTracked(WECOM_WS_CMD.UPLOAD_MEDIA_CHUNK, {
            upload_id: uploadId,
            chunk_index: index,
            base64_data: chunk
          })
          break
        } catch (err) {
          if (attempt >= 2 || isClosed()) {
            throw err
          }
          await new Promise<void>((resolve) => setTimeout(resolve, 500 * (attempt + 1)))
        }
      }
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(limit, totalChunks) }, () => worker()))
  } catch (err) {
    failed = err
    throw err
  }

  const finishRes = await sendTracked(WECOM_WS_CMD.UPLOAD_MEDIA_FINISH, {
    upload_id: uploadId
  })
  const mediaId = finishRes.media_id
  if (typeof mediaId !== 'string' || !mediaId) {
    throw new WeComApiError('WeCom upload finish returned no media_id')
  }
  return mediaId
}

const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024

export async function downloadWeComFile(
  url: string,
  aesKey: string,
  opts?: { signal?: AbortSignal; maxBytes?: number }
): Promise<Buffer> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('Invalid file download URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported download protocol: ${parsed.protocol}`)
  }
  const response = await fetch(url, { signal: opts?.signal })
  if (!response.ok) {
    throw new Error(`WeCom file download failed: HTTP ${response.status}`)
  }
  const maxBytes = opts?.maxBytes ?? MAX_DOWNLOAD_BYTES
  const limit = maxBytes + 64
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`WeCom file too large (limit ${maxBytes} bytes)`)
  }
  const chunks: Buffer[] = []
  let total = 0
  const reader = response.body?.getReader()
  if (reader) {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) {
          break
        }
        const chunk = Buffer.from(value)
        total += chunk.length
        if (total > limit) {
          await reader.cancel().catch(() => undefined)
          throw new Error(`WeCom file too large (limit ${maxBytes} bytes)`)
        }
        chunks.push(chunk)
      }
    } finally {
      reader.releaseLock()
    }
  } else {
    const buf = Buffer.from(await response.arrayBuffer())
    if (buf.length > limit) {
      throw new Error(`WeCom file too large (limit ${maxBytes} bytes)`)
    }
    chunks.push(buf)
  }
  return decryptWeComFile(Buffer.concat(chunks), aesKey)
}
