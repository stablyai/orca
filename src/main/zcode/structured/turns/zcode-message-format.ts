import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'

const MAX_INLINE_IMAGE_BYTES = 16 * 1024 * 1024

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
          const mimeType = match[1].toLowerCase()
          const dataBase64 = match[2].replace(/\s+/gu, '')
          attachments.push({
            kind: 'image',
            filename: block.alt || 'image.png',
            mimeType,
            dataBase64,
            ...(block.path ? { localPath: block.path } : {}),
            sizeBytes: Buffer.byteLength(dataBase64, 'base64')
          })
          continue
        }
      }
      if (block.path) {
        try {
          const data = await readFile(block.path)
          if (data.byteLength <= MAX_INLINE_IMAGE_BYTES) {
            const mimeType = MIME_BY_EXT[extname(block.path).toLowerCase()] ?? 'image/png'
            attachments.push({
              kind: 'image',
              filename: block.alt || basename(block.path),
              mimeType,
              localPath: block.path,
              dataBase64: data.toString('base64'),
              sizeBytes: data.byteLength
            })
          }
        } catch {
          // Ignore unreadable image references rather than crashing the turn.
        }
      }
    }
  }

  return {
    content: textParts.join('\n').trim(),
    attachments
  }
}
