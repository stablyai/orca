import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import { readNonEmptyString as readString } from '../../app-server/zcode-json-record'
import type { ZcodeSendAttachment } from './zcode-message-format'

const V4_ATTACHMENT_CHUNK_BYTES = 512 * 1024
const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//u

type ZcodeV4AttachmentRef = {
  ref: string
  fileName: string
  mime: string
  bytes: number
}

/** Map local file attachments directly and stage inline-only images through v4/attachment upload. */
export async function resolveZcodeV4SendAttachments(input: {
  connection: ZcodeAppServerConnection
  workspace: { workspaceKey: string; workspacePath: string }
  providerSessionId: string
  attachments: readonly ZcodeSendAttachment[]
  timeoutMs: number
  signal?: AbortSignal
}): Promise<ZcodeV4AttachmentRef[]> {
  const { connection, workspace, providerSessionId, attachments, timeoutMs, signal } = input
  const resolved: ZcodeV4AttachmentRef[] = []
  for (const att of attachments) {
    if (att.localPath && isAbsolute(att.localPath) && !URI_SCHEME_RE.test(att.localPath)) {
      resolved.push({
        ref: att.localPath,
        fileName: att.filename,
        mime: att.mimeType,
        bytes: att.sizeBytes ?? (att.dataBase64 ? Buffer.byteLength(att.dataBase64, 'base64') : 0)
      })
      continue
    }
    if (!att.dataBase64) {
      throw new Error(
        `Attachment "${att.filename}" has neither a local file path nor inline data for ZCode`
      )
    }
    const raw = Buffer.from(att.dataBase64, 'base64')
    const totalChunks =
      raw.byteLength === 0 ? 0 : Math.ceil(raw.byteLength / V4_ATTACHMENT_CHUNK_BYTES)
    const uploadId = `orca_${randomUUID().replace(/-/gu, '')}`
    const connectionId = 'orca'
    const checksum = `sha256:${createHash('sha256').update(raw).digest('hex')}`
    await connection.request(
      'v4/attachment/begin',
      {
        workspace,
        connectionId,
        uploadId,
        sessionId: providerSessionId,
        fileName: att.filename,
        mime: att.mimeType,
        totalBytes: raw.byteLength,
        totalChunks,
        checksum
      },
      { timeoutMs, signal }
    )
    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
      const slice = raw.subarray(
        chunkIndex * V4_ATTACHMENT_CHUNK_BYTES,
        (chunkIndex + 1) * V4_ATTACHMENT_CHUNK_BYTES
      )
      await connection.request(
        'v4/attachment/chunk',
        {
          connectionId,
          uploadId,
          sessionId: providerSessionId,
          chunkIndex,
          dataBase64: slice.toString('base64')
        },
        { timeoutMs, signal }
      )
    }
    const committed = await connection.request<Record<string, unknown>>(
      'v4/attachment/commit',
      { connectionId, uploadId, sessionId: providerSessionId },
      { timeoutMs, signal }
    )
    const ref = readString(committed?.ref)
    if (!ref) {
      throw new Error(`ZCode did not return an attachment reference for "${att.filename}"`)
    }
    resolved.push({
      ref,
      fileName: att.filename,
      mime: att.mimeType,
      bytes: raw.byteLength
    })
  }
  return resolved
}
