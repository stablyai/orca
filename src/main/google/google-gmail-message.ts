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

export type GmailBodyMimeType = 'text/plain' | 'text/html'

export function decodePartData(data: string | undefined): string {
  return data ? Buffer.from(data, 'base64url').toString('utf-8') : ''
}

export function partsOfMimeType(part: Part | undefined, mimeType: GmailBodyMimeType): Part[] {
  const found: Part[] = []
  const walk = (node: Part): void => {
    if (node.filename) {
      return
    }
    if (node.mimeType === mimeType) {
      found.push(node)
    }
    node.parts?.forEach(walk)
  }
  if (part) {
    walk(part)
  }
  return found
}

export function bodyPartTypes(part: Part | undefined): GmailBodyMimeType[] {
  const types: GmailBodyMimeType[] = []
  if (partsOfMimeType(part, 'text/plain').length > 0) {
    types.push('text/plain')
  }
  if (partsOfMimeType(part, 'text/html').length > 0) {
    types.push('text/html')
  }
  return types
}

/** The text parts used by the body reader: plain parts, or HTML when there are no plain parts. */
export function bodyParts(part: Part | undefined): Part[] {
  const plain = partsOfMimeType(part, 'text/plain')
  return plain.length > 0 ? plain : partsOfMimeType(part, 'text/html')
}

/** One body part's text from its base64url `data`, with HTML turned into text. */
export function partText(part: Part, data: string | undefined): string {
  return part.mimeType === 'text/html' ? htmlToText(decodePartData(data)) : decodePartData(data)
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
