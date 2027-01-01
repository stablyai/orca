// The Gmail message shape Orca reads, and what it takes from one: headers, text and attachments.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { GmailAttachment } from '#shared/google/google-read-types'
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

export const DraftListSchema = lazyZodSchema(() =>
  z.object({
    drafts: z
      .array(z.object({ id: z.string(), message: z.object({ id: z.string() }) }))
      .default([]),
    nextPageToken: z.string().optional()
  })
)

const partHeader = (part: Part | undefined, name: string): string | undefined =>
  part?.headers?.find((entry) => entry.name.toLowerCase() === name.toLowerCase())?.value

export const header = (message: Message, name: string): string | undefined =>
  partHeader(message.payload, name)

export const isDraft = (message: Message): boolean => message.labelIds?.includes('DRAFT') ?? false

export const sentAt = (message: Message): number => Number(message.internalDate ?? 0)

function decode(data: string | undefined): string {
  return data ? Buffer.from(data, 'base64url').toString('utf-8') : ''
}

// MIME type and subtype are case-insensitive. Keep the supplied spelling on attachment metadata.
const mediaType = (part: Part): string | undefined => part.mimeType?.toLowerCase()

const hasContent = (part: Part): boolean => Boolean(part.body?.data || part.body?.attachmentId)

// Separately stored text is fetched later. A blank inline version must not hide the HTML one.
const isBlankPlain = (part: Part): boolean =>
  mediaType(part) === 'text/plain' && !part.body?.attachmentId && !decode(part.body?.data).trim()

// A quoted value is one token, so text inside it is never read as another parameter.
const HEADER_PARAMETER = /;\s*([^\s=;]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s;]+))/g

/** RFC 2387: the part the `start` parameter names. */
function namedRoot(related: Part): Part | undefined {
  const contentType = partHeader(related, 'Content-Type') ?? ''
  for (const [, name, quoted, bare] of contentType.matchAll(HEADER_PARAMETER)) {
    if (name?.toLowerCase() === 'start') {
      const rootId = quoted ?? bare
      return related.parts?.find((part) => partHeader(part, 'Content-ID')?.trim() === rootId)
    }
  }
  return undefined
}

/** The named root's text, even when empty; else the first part with something to read. */
function relatedBodyParts(related: Part, isSkipped: (part: Part) => boolean): Part[] {
  const root = namedRoot(related)
  const rootText = root ? textParts(root, isSkipped) : []
  if (rootText.length > 0) {
    return rootText
  }
  for (const part of related.parts ?? []) {
    const found = part === root ? [] : textParts(part, isSkipped)
    if (found.some(hasContent)) {
      return found
    }
  }
  return []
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
  const type = mediaType(part)
  if ((type === 'text/plain' && hasContent(part)) || type === 'text/html') {
    return [part]
  }
  if (type === 'multipart/related') {
    return relatedBodyParts(part, isSkipped)
  }
  const children = part.parts ?? []
  const sections = new Set<Part>()
  const found = children.flatMap((child) => {
    const parts = textParts(child, isSkipped)
    if (mediaType(child) === 'multipart/alternative') {
      for (const section of parts) {
        sections.add(section)
      }
    }
    return parts
  })
  // Keep whitespace in plain-only drafts, including when saving them again.
  if (!found.some((child) => mediaType(child) === 'text/html')) {
    return found
  }
  const readable = found.filter((child) => !isBlankPlain(child))
  // Many senders put the plain and HTML versions of one text directly under multipart/mixed.
  const plain = readable.filter((child) => mediaType(child) === 'text/plain')
  if (plain.length === 0) {
    return readable
  }
  if (type === 'multipart/alternative') {
    return plain
  }
  const versions = new Set(plain)
  if (!children.some((child) => versions.has(child))) {
    return readable
  }
  // An alternative group has already selected its own body, independent of a plain cover note.
  return readable.filter((child) => versions.has(child) || sections.has(child))
}

/** One body part's text from its base64url `data`, with HTML turned into text. */
export async function partText(part: Part, data: string | undefined): Promise<string> {
  return mediaType(part) === 'text/html' ? htmlMessageToText(decode(data)) : decode(data)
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
