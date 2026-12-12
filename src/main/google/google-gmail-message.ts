// The Gmail message shape Orca reads, and what it takes from one: headers, text and attachments.
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { GmailAttachment } from '../../shared/google/google-read-types'
import { htmlToText } from './google-html-text'

export type Part = {
  partId?: string
  mimeType?: string
  filename?: string
  headers?: { name: string; value: string }[]
  body?: { data?: string; attachmentId?: string; size?: number }
  parts?: Part[]
}
export const PartSchema: z.ZodType<Part> = lazyZodSchema(() =>
  z.lazy(() =>
    z.object({
      partId: z.string().optional(),
      mimeType: z.string().optional(),
      filename: z.string().optional(),
      headers: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
      body: z
        .object({
          data: z.string().optional(),
          attachmentId: z.string().optional(),
          size: z.number().optional()
        })
        .optional(),
      parts: z.array(PartSchema).optional()
    })
  )
)
export const MessageSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    threadId: z.string(),
    snippet: z.string().optional(),
    labelIds: z.array(z.string()).optional(),
    internalDate: z.string().optional(),
    payload: PartSchema.optional()
  })
)
export type Message = z.infer<typeof MessageSchema>
export const ThreadSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    messages: z.array(MessageSchema).default([])
  })
)
export const ThreadListSchema = lazyZodSchema(() =>
  z.object({
    threads: z.array(z.object({ id: z.string() })).default([]),
    nextPageToken: z.string().optional(),
    resultSizeEstimate: z.number().optional()
  })
)

export const header = (message: Message, name: string): string | undefined =>
  message.payload?.headers?.find((entry) => entry.name.toLowerCase() === name.toLowerCase())?.value

export const sentAt = (message: Message): number => Number(message.internalDate ?? 0)

function withoutMimeComments(value: string): string {
  let result = ''
  let depth = 0
  let quoted = false
  let escaped = false
  for (const char of value) {
    if (escaped) {
      if (depth === 0) {
        result += char
      }
      escaped = false
      continue
    }
    if (char === '\\' && (quoted || depth > 0)) {
      if (depth === 0) {
        result += char
      }
      escaped = true
      continue
    }
    if (depth > 0) {
      if (char === '(') {
        depth++
      } else if (char === ')') {
        depth--
      }
      continue
    }
    if (char === '"') {
      quoted = !quoted
    }
    if (char === '(' && !quoted) {
      depth = 1
      result += ' '
    } else {
      result += char
    }
  }
  return result
}

function decode(part: Part, data: string | undefined): string {
  if (!data) {
    return ''
  }
  const bytes = Buffer.from(data, 'base64url')
  const contentType = part.headers?.find((entry) => entry.name.toLowerCase() === 'content-type')
  // Consume complete parameters so semicolons in another quoted value cannot declare a charset.
  const parameters = /(?:^|;)\s*([^=;\s]+)\s*=\s*(?:"((?:\\[\s\S]|[^"\\])*)"|([^;\s]+))/g
  for (const [, name, quoted, token] of withoutMimeComments(contentType?.value ?? '').matchAll(
    parameters
  )) {
    if (name?.toLowerCase() !== 'charset') {
      continue
    }
    const label = quoted === undefined ? token : quoted.replace(/\\([\s\S])/g, '$1')
    try {
      // MIME UTF-16 uses its BOM, or big-endian without one (RFC 2781 section 4.3).
      const encoding =
        label?.trim().toLowerCase() === 'utf-16'
          ? bytes[0] === 0xff && bytes[1] === 0xfe
            ? 'utf-16le'
            : 'utf-16be'
          : label
      return new TextDecoder(encoding).decode(bytes)
    } catch {
      // Unknown labels must not prevent reading the rest of a thread.
      break
    }
  }
  return bytes.toString('utf-8')
}

/** The text parts used by the body reader: plain parts, or HTML when there are no plain parts. */
export function bodyParts(part: Part | undefined): Part[] {
  const plain: Part[] = []
  const html: Part[] = []
  const walk = (node: Part): void => {
    if (node.filename) {
      return
    }
    if (node.mimeType === 'text/plain') {
      plain.push(node)
    } else if (node.mimeType === 'text/html') {
      html.push(node)
    }
    node.parts?.forEach(walk)
  }
  if (part) {
    walk(part)
  }
  return plain.length > 0 ? plain : html
}

/** One body part's text from its base64url `data`, with HTML turned into text. */
export function partText(part: Part, data: string | undefined): string {
  const text = decode(part, data)
  return part.mimeType === 'text/html' ? htmlToText(text) : text
}

/** Gmail gives the top-level part an empty partId, so an attachment that is the whole message
 * is named by this instead. */
export const TOP_PART_ID = 'top'

type AttachmentPart = { attachment: GmailAttachment; body: NonNullable<Part['body']> }

function attachmentParts(message: Message): AttachmentPart[] {
  const found: AttachmentPart[] = []
  const walk = (node: Part): void => {
    const body = node.body
    const partId = node.partId || (node === message.payload ? TOP_PART_ID : undefined)
    if (node.filename && body && (body.attachmentId || body.data !== undefined) && partId) {
      found.push({
        attachment: {
          ref: `gmail:att:${message.id}:${partId}`,
          name: node.filename,
          ...(node.mimeType ? { type: node.mimeType } : {}),
          ...(body.size !== undefined ? { size: body.size } : {})
        },
        body
      })
    }
    node.parts?.forEach(walk)
  }
  if (message.payload) {
    walk(message.payload)
  }
  return found
}

export function attachmentsOf(message: Message): GmailAttachment[] {
  return attachmentParts(message).map((entry) => entry.attachment)
}

/** The attachment `attachmentsOf` lists under `ref`, with the body that holds its bytes. */
export function attachmentPart(message: Message, ref: string): AttachmentPart | undefined {
  return attachmentParts(message).find((entry) => entry.attachment.ref === ref)
}
