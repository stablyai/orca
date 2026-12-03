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

function decode(data: string | undefined): string {
  return data ? Buffer.from(data, 'base64url').toString('utf-8') : ''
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

/** The message's text: its plain part, else its HTML as text. */
export function bodyText(part: Part | undefined): string {
  return bodyParts(part)
    .map((node) =>
      node.mimeType === 'text/html' ? htmlToText(decode(node.body?.data)) : decode(node.body?.data)
    )
    .join('\n')
    .trim()
}

export function attachmentsOf(message: Message): GmailAttachment[] {
  const found: GmailAttachment[] = []
  const walk = (node: Part): void => {
    const body = node.body
    if (node.filename && body && (body.attachmentId || body.data !== undefined) && node.partId) {
      found.push({
        ref: `gmail:att:${message.id}:${node.partId}`,
        name: node.filename,
        ...(node.mimeType ? { type: node.mimeType } : {}),
        ...(body.size !== undefined ? { size: body.size } : {})
      })
    }
    node.parts?.forEach(walk)
  }
  if (message.payload) {
    walk(message.payload)
  }
  return found
}

export function findPart(node: Part | undefined, partId: string): Part | undefined {
  if (!node) {
    return undefined
  }
  if (node.partId === partId) {
    return node
  }
  for (const child of node.parts ?? []) {
    const found = findPart(child, partId)
    if (found) {
      return found
    }
  }
  return undefined
}
