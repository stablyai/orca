// The Gmail message shape Orca reads, and what it takes from one: headers, text and attachments.
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { GmailAttachment } from '../../shared/google/google-read-types'
import { htmlMessageToText } from './google-html-text'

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

const partHeader = (part: Part | undefined, name: string): string | undefined =>
  part?.headers?.find((entry) => entry.name.toLowerCase() === name.toLowerCase())?.value

export const header = (message: Message, name: string): string | undefined =>
  partHeader(message.payload, name)

export const sentAt = (message: Message): number => Number(message.internalDate ?? 0)

function decode(data: string | undefined): string {
  return data ? Buffer.from(data, 'base64url').toString('utf-8') : ''
}

// A plain version with no payload must not hide the HTML one.
const isPlain = (part: Part): boolean =>
  part.mimeType === 'text/plain' && Boolean(part.body?.data || part.body?.attachmentId)

/** RFC 2387: the root is the part `start` names, else the first. */
function relatedRootFirst(related: Part): Part[] {
  const start = /;\s*start\s*=\s*(?:"([^"]*)"|([^\s;]+))/i.exec(
    partHeader(related, 'Content-Type') ?? ''
  )
  const rootId = start?.[1] ?? start?.[2]
  const parts = related.parts ?? []
  const root = rootId && parts.find((part) => partHeader(part, 'Content-ID')?.trim() === rootId)
  return root ? [root, ...parts.filter((part) => part !== root)] : parts
}

const isNamedFile = (part: Part): boolean => Boolean(part.filename)

// Senders may leave an attachment unnamed. A container's own text parts are still read.
const isAttachment = (part: Part): boolean =>
  isNamedFile(part) ||
  (!part.parts?.length && /^\s*attachment\b/i.test(partHeader(part, 'Content-Disposition') ?? ''))

/** The text parts to show, in message order, chosen within each MIME group. */
export function bodyParts(payload: Part | undefined): Part[] {
  if (!payload) {
    return []
  }
  const found = textParts(payload, isAttachment)
  // A message whose only text is an unnamed attachment still shows it.
  return found.length > 0 ? found : textParts(payload, isNamedFile)
}

function textParts(part: Part, isSkipped: (part: Part) => boolean): Part[] {
  if (isSkipped(part)) {
    return []
  }
  if (isPlain(part) || part.mimeType === 'text/html') {
    return [part]
  }
  if (part.mimeType === 'multipart/related') {
    for (const candidate of relatedRootFirst(part)) {
      const found = textParts(candidate, isSkipped)
      if (found.length > 0) {
        return found
      }
    }
    return []
  }
  const children = part.parts ?? []
  const found = children.flatMap((child) => textParts(child, isSkipped))
  // Many senders put the plain and HTML versions of one text directly under multipart/mixed.
  const hasVersions =
    part.mimeType === 'multipart/alternative' ||
    children.some((child) => isPlain(child) && !isSkipped(child))
  const plain = hasVersions ? found.filter(isPlain) : []
  return plain.length > 0 ? plain : found
}

/** One body part's text from its base64url `data`, with HTML turned into text. */
export async function partText(part: Part, data: string | undefined): Promise<string> {
  return part.mimeType === 'text/html' ? htmlMessageToText(decode(data)) : decode(data)
}

/** Gmail gives the top-level part an empty partId, so an attachment that is the whole message
 * is named by this instead. */
export const TOP_PART_ID = 'top'

// The name Gmail itself shows for one.
const UNNAMED_ATTACHMENT = 'noname'

type AttachmentPart = { attachment: GmailAttachment; body: NonNullable<Part['body']> }

function attachmentParts(message: Message): AttachmentPart[] {
  const found: AttachmentPart[] = []
  const shown = new Set(bodyParts(message.payload))
  const walk = (node: Part): void => {
    const body = node.body
    const partId = node.partId || (node === message.payload ? TOP_PART_ID : undefined)
    const listed = isNamedFile(node) || (isAttachment(node) && !shown.has(node))
    if (listed && body && (body.attachmentId || body.data !== undefined) && partId) {
      found.push({
        attachment: {
          ref: `gmail:att:${message.id}:${partId}`,
          name: node.filename || UNNAMED_ATTACHMENT,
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
