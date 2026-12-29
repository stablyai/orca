// Sends a workspace picture or file to WeCom: three-step chunked upload, then a media message.
import { createHash } from 'node:crypto'
import type { WeComWsClient } from './wecom-ws-client'

const CHUNK_BYTES = 512 * 1024
const MAX_CHUNKS = 100

export const WECOM_UPLOAD_COMMANDS = {
  init: 'aibot_upload_media_init',
  chunk: 'aibot_upload_media_chunk',
  finish: 'aibot_upload_media_finish'
} as const

export type WecomUploadKind = 'image' | 'file'

const field = (body: unknown, name: string): string | null => {
  const value =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only a string field is read from an ack body.
    body !== null && typeof body === 'object' ? (body as Record<string, unknown>)[name] : undefined
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** Uploads one file over the existing socket; the returned media_id is valid for three days. */
export async function uploadWecomMedia(
  client: WeComWsClient,
  input: { kind: WecomUploadKind; filename: string; bytes: Buffer }
): Promise<string> {
  const chunks = Math.ceil(input.bytes.length / CHUNK_BYTES)
  if (input.bytes.length === 0 || chunks > MAX_CHUNKS) {
    throw new Error('wecom_upload_size')
  }
  const init = await client.command(WECOM_UPLOAD_COMMANDS.init, {
    type: input.kind,
    filename: input.filename,
    total_size: input.bytes.length,
    total_chunks: chunks,
    md5: createHash('md5').update(input.bytes).digest('hex')
  })
  const uploadId = init.errcode === 0 ? field(init.body, 'upload_id') : null
  if (!uploadId) {
    throw new Error('wecom_upload_init')
  }
  for (let index = 0; index < chunks; index += 1) {
    const ack = await client.command(WECOM_UPLOAD_COMMANDS.chunk, {
      upload_id: uploadId,
      chunk_index: index,
      base64_data: input.bytes
        .subarray(index * CHUNK_BYTES, (index + 1) * CHUNK_BYTES)
        .toString('base64')
    })
    if (ack.errcode !== 0) {
      throw new Error('wecom_upload_chunk')
    }
  }
  const finish = await client.command(WECOM_UPLOAD_COMMANDS.finish, { upload_id: uploadId })
  const mediaId = finish.errcode === 0 ? field(finish.body, 'media_id') : null
  if (!mediaId) {
    throw new Error('wecom_upload_finish')
  }
  return mediaId
}
