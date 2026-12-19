// Gmail reads for `orca gmail search|read`: threads found with Gmail's own search syntax, and a
// thread or message as text, paged by offset across its bodies. Mail is someone else's
// words; the CLI shows it fenced as content.
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { mapWithConcurrencyUntilFailure } from '../../shared/concurrency/map-with-concurrency'
import type {
  GmailAttachment,
  GmailMessageView,
  GmailReadView,
  GmailSearchView
} from '../../shared/google/google-read-types'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import {
  formatMegabytes,
  TOOL_DOWNLOAD_MAX_BYTES,
  TOOL_LIST_PAGE_SIZE,
  TOOL_TEXT_PAGE_CHARS
} from '../../shared/tool-output-limits'
import { GoogleToolError, parseGoogleJson, type GoogleApi } from './google-api-client'
import {
  attachmentPart,
  attachmentsOf,
  bodyParts,
  bodyPartTypes,
  decodePartData,
  header,
  MessageSchema,
  partsOfMimeType,
  partText,
  sentAt,
  ThreadListSchema,
  ThreadSchema,
  TOP_PART_ID,
  type GmailBodyMimeType,
  type Message
} from './google-gmail-message'
import { parseGmailRef } from './google-gmail-ref'
import { htmlToText } from './google-html-text'

export const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me'
// Gmail's per-user concurrency limit answers 429 well before 50 parallel reads.
export const GMAIL_CALLS_AT_ONCE = 10
const AttachmentSchema = lazyZodSchema(() =>
  z.object({ data: z.string(), size: z.number().optional() })
)

export async function searchGmail(
  api: GoogleApi,
  args: { query: string; pageToken?: string; limit?: number }
): Promise<GmailSearchView> {
  const url = new URL(`${GMAIL}/threads`)
  url.searchParams.set('q', args.query)
  url.searchParams.set('maxResults', String(Math.min(args.limit ?? TOOL_LIST_PAGE_SIZE, 50)))
  if (args.pageToken) {
    url.searchParams.set('pageToken', args.pageToken)
  }
  const list = await api.get('gmail', url.toString(), parseGoogleJson(ThreadListSchema))
  const threads = await mapWithConcurrencyUntilFailure(
    list.threads,
    GMAIL_CALLS_AT_ONCE,
    async ({ id }) => {
      const thread = new URL(`${GMAIL}/threads/${id}`)
      thread.searchParams.set('format', 'metadata')
      for (const name of ['From', 'Subject', 'Date']) {
        thread.searchParams.append('metadataHeaders', name)
      }
      return api.find('gmail', thread.toString(), parseGoogleJson(ThreadSchema))
    }
  )
  return {
    account: api.email,
    ...(list.resultSizeEstimate !== undefined ? { estimate: list.resultSizeEstimate } : {}),
    ...(list.nextPageToken ? { nextPageToken: list.nextPageToken } : {}),
    threads: threads.flatMap((thread) => {
      const first = thread?.messages[0]
      const last = thread?.messages.at(-1)
      if (!thread || !first || !last) {
        return []
      }
      return [
        {
          ref: `gmail:thread:${thread.id}`,
          subject: header(first, 'Subject') ?? '',
          from: header(last, 'From') ?? '',
          at: sentAt(last),
          // Gmail's snippets keep HTML entities (&#39;).
          snippet: htmlToText(last.snippet ?? ''),
          messages: thread.messages.length,
          unread: thread.messages.some((message) => message.labelIds?.includes('UNREAD') ?? false)
        }
      ]
    })
  }
}

const MESSAGE_FRAMING_CHARS = 300
const ATTACHMENT_LINE_CHARS = 250
const MIN_FIRST_TEXT_CHARS = 2_000
const HEADER_MAX_CHARS = 2_000

function clipHeader(value: string | undefined): string {
  const text = value ?? ''
  return text.length > HEADER_MAX_CHARS
    ? `${sliceAtCodeUnitLimit(text, HEADER_MAX_CHARS)} (cut)`
    : text
}

async function gmailAttachmentData(
  api: GoogleApi,
  messageId: string,
  attachmentId: string
): Promise<string> {
  const answer = await api.get(
    'gmail',
    `${GMAIL}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
    parseGoogleJson(AttachmentSchema)
  )
  return answer.data
}

/** The message's raw decoded content for one body MIME type, or undefined when none exist. */
export async function gmailRawPartContent(
  api: GoogleApi,
  message: Message,
  mimeType: GmailBodyMimeType
): Promise<string | undefined> {
  const parts = partsOfMimeType(message.payload, mimeType)
  if (parts.length === 0) {
    return undefined
  }
  const contents: string[] = []
  for (const part of parts) {
    const { data, attachmentId } = part.body ?? {}
    const stored =
      !data && attachmentId ? await gmailAttachmentData(api, message.id, attachmentId) : data
    contents.push(decodePartData(stored))
  }
  return contents.join('\n')
}

/** The message's text: its plain parts, else its HTML as text, either of which Gmail may store
 * behind an attachment id. */
export async function gmailBodyText(
  api: GoogleApi,
  message: Message,
  options: { preserveWhitespace?: boolean } = {}
): Promise<string> {
  const texts: string[] = []
  for (const part of bodyParts(message.payload)) {
    const { data, attachmentId } = part.body ?? {}
    const stored =
      !data && attachmentId ? await gmailAttachmentData(api, message.id, attachmentId) : data
    texts.push(partText(part, stored))
  }
  const text = texts.join('\n')
  return options.preserveWhitespace ? text : text.trim()
}

/** A thread or message as text; `offset` pages through its bodies, oldest first. */
export async function readGmail(
  api: GoogleApi,
  args: { ref: string; offset?: number }
): Promise<GmailReadView> {
  const target = parseGmailRef(args.ref)
  const messages =
    target.kind === 'thread'
      ? (
          await api.get(
            'gmail',
            `${GMAIL}/threads/${target.id}?format=full`,
            parseGoogleJson(ThreadSchema)
          )
        ).messages
      : [
          await api.get(
            'gmail',
            `${GMAIL}/messages/${target.id}?format=full`,
            parseGoogleJson(MessageSchema)
          )
        ]
  const first = messages[0]
  const start = Math.max(0, args.offset ?? 0)
  let seen = 0
  let shown = 0
  let nextOffset: number | undefined
  const views: GmailMessageView[] = []
  for (const message of messages) {
    if (nextOffset !== undefined) {
      break
    }
    const who = {
      from: clipHeader(header(message, 'From')),
      to: clipHeader(header(message, 'To')),
      cc: clipHeader(header(message, 'Cc'))
    }
    const attachments = attachmentsOf(message)
    // Headers and attachment lines share the page, so the printed answer stays under the cap.
    const framing =
      MESSAGE_FRAMING_CHARS +
      who.from.length +
      who.to.length +
      who.cc.length +
      attachments.length * ATTACHMENT_LINE_CHARS
    const room = TOOL_TEXT_PAGE_CHARS - shown - framing
    // Once a message is shown, later ones start at their first character, so a full page stops
    // before fetching a body it would not show.
    if (views.length > 0 && room <= 0) {
      nextOffset = seen
      break
    }
    const body = await gmailBodyText(api, message)
    const before = seen
    // An empty body still takes one position so a page of attachment-only messages moves the cursor.
    seen += Math.max(1, body.length)
    // Bodies an earlier page already showed are skipped.
    if (start >= seen) {
      continue
    }
    const from = Math.max(0, start - before)
    // The first message on a page always shows some text, so --offset always moves on.
    const text = sliceAtCodeUnitLimit(body.slice(from), Math.max(room, MIN_FIRST_TEXT_CHARS))
    shown += text.length + framing
    if (from + text.length < body.length) {
      nextOffset = before + from + text.length
    }
    const partTypes = bodyPartTypes(message.payload)
    views.push({
      ref: `gmail:msg:${message.id}`,
      from: who.from,
      to: who.to,
      ...(who.cc ? { cc: who.cc } : {}),
      at: sentAt(message),
      body: text,
      ...(partTypes.length > 0 ? { bodyParts: partTypes } : {}),
      ...(from > 0 || from + text.length < body.length
        ? { part: { from, to: from + text.length, of: body.length } }
        : {}),
      attachments
    })
  }
  return {
    account: api.email,
    ref: first ? `gmail:thread:${first.threadId}` : `gmail:${target.kind}:${target.id}`,
    subject: first ? (header(first, 'Subject') ?? '') : '',
    messages: views,
    ...(nextOffset !== undefined ? { nextOffset } : {})
  }
}

const ATTACHMENT_REF = new RegExp(`^gmail:att:([A-Za-z0-9]+):(?:[0-9.]+|${TOP_PART_ID})$`)

/** One attachment's bytes, found by its message and part (Gmail's own attachment ids change). */
export async function downloadGmailAttachment(
  api: GoogleApi,
  ref: string
): Promise<GmailAttachment & { data: string }> {
  const match = ATTACHMENT_REF.exec(ref.trim())
  if (!match?.[1]) {
    throw new GoogleToolError(
      'Name an attachment as `orca gmail read` lists it: gmail:att:<message>:<part>.'
    )
  }
  const [, messageId] = match
  const message = await api.get(
    'gmail',
    `${GMAIL}/messages/${messageId}?format=full`,
    parseGoogleJson(MessageSchema)
  )
  const found = attachmentPart(message, ref.trim())
  if (!found) {
    throw new GoogleToolError('That message has no such attachment.')
  }
  const { attachment, body } = found
  if ((attachment.size ?? 0) > TOOL_DOWNLOAD_MAX_BYTES) {
    throw new GoogleToolError(
      `${attachment.name} is larger than ${formatMegabytes(TOOL_DOWNLOAD_MAX_BYTES)}, more than Orca hands an agent at once; open it in Gmail.`
    )
  }
  const data = body.attachmentId
    ? await gmailAttachmentData(api, messageId, body.attachmentId)
    : (body.data ?? '')
  return { ...attachment, data: Buffer.from(data, 'base64url').toString('base64') }
}
