import { basename, extname } from 'node:path'
import { detectImageFileSignature } from '#shared/file-content/image-file-signature'
import { readNodeFileWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { errorMessage } from '#shared/errors/error-message'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'

// Keep raw image bytes under 11 MiB so base64 JSON fits comfortably inside the 16 MiB write queue.
const MAX_INLINE_IMAGE_BYTES = 11 * 1024 * 1024

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml'
}

export type ZcodeSendAttachment = {
  kind: 'image'
  filename: string
  mimeType: string
  localPath?: string
  dataBase64?: string
  sizeBytes?: number
}

export async function formatZcodeUserMessage(body: AgentJournalMessageItem): Promise<{
  content: string
  attachments: ZcodeSendAttachment[]
}> {
  const textParts: string[] = []
  const attachments: ZcodeSendAttachment[] = []

  for (const block of body.blocks) {
    if (block.type === 'text') {
      textParts.push(block.text)
      continue
    }
    if (block.type === 'image-ref') {
      if (block.url && block.url.startsWith('data:')) {
        const match = /^data:([^;,]+);base64,([\s\S]+)$/iu.exec(block.url)
        if (match?.[1] && match[2]) {
          const declaredMimeType = match[1].toLowerCase()
          const dataBase64 = match[2].replace(/\s+/gu, '')
          const sizeBytes = Buffer.byteLength(dataBase64, 'base64')
          if (
            !sizeBytes ||
            sizeBytes > MAX_INLINE_IMAGE_BYTES ||
            !declaredMimeType.startsWith('image/') ||
            !/^[A-Za-z0-9+/]+={0,2}$/u.test(dataBase64) ||
            dataBase64.length % 4 === 1
          ) {
            throw new Error('ZCode needs a non-empty image of at most 11 MiB.')
          }
          const mimeType =
            detectImageFileSignature(Buffer.from(dataBase64.slice(0, 24), 'base64'))?.mimeType ??
            declaredMimeType
          attachments.push({
            kind: 'image',
            filename: block.alt || 'image.png',
            mimeType,
            dataBase64,
            ...(block.path ? { localPath: block.path } : {}),
            sizeBytes
          })
          continue
        }
      }
      if (block.path) {
        let data: Buffer
        try {
          data = (
            await readNodeFileWithinLimit(block.path, MAX_INLINE_IMAGE_BYTES, {
              regularFileOnly: true
            })
          ).buffer
        } catch (error) {
          throw new Error(
            `Could not read attached image "${block.alt || basename(block.path)}": ${errorMessage(error)}`
          )
        }
        if (!data.length) {
          throw new Error('The attached image is empty.')
        }
        const mimeType =
          detectImageFileSignature(data)?.mimeType ??
          MIME_BY_EXT[extname(block.path).toLowerCase()] ??
          'image/png'
        attachments.push({
          kind: 'image',
          filename: block.alt || basename(block.path),
          mimeType,
          localPath: block.path,
          dataBase64: data.toString('base64'),
          sizeBytes: data.byteLength
        })
      } else {
        throw new Error('ZCode needs a local file or inline image data for every attachment.')
      }
    }
  }

  return {
    content: textParts.join('\n').trim(),
    attachments
  }
}
