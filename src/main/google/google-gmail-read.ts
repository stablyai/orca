// Gmail reads for `orca gmail search|read`: threads found with Gmail's own search syntax, and a
// thread or message as text, paged by offset across its bodies. Mail is someone else's
// words; the CLI shows it fenced as content.
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { mapWithConcurrencyUntilFailure } from '../../shared/concurrency/map-with-concurrency'
import type {
  GmailAttachment,
  GmailBodyFormat,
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
import {
  GoogleToolError,
  parseGoogleJson,
  type GoogleApi,
  type GoogleDownloadLimits
} from './google-api-client'
import { gmailAttachmentBytes } from './google-gmail-attachment-bytes'
import {
  attachmentPart,
  attachmentsOf,
  bodyParts,
  DraftListSchema,
  header,
  isDraft,
  MessageSchema,
  partText,
  sentAt,
  ThreadListSchema,
  ThreadSchema,
  TOP_PART_ID,
  type Message,
  type Part,
  type PlainVersions
} from './google-gmail-message'
import { parseGmailRef } from './google-gmail-ref'
import { gmailSenderCheck } from './google-gmail-sender-check'
import { htmlToText } from './google-html-text'

export const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me'
// Gmail's per-user concurrency limit answers 429 well before 50 parallel reads.
export const GMAIL_CALLS_AT_ONCE = 10
const AttachmentSchema = lazyZodSchema(() =>
  z.object({ data: z.string(), size: z.number().optional() })
)

const QUOTED_PLACE = /\b((?:in|is|label):[({]?)"([^"\s]*)"/gi
const QUOTED = /"[^"]*"/g
// An excluded group, or one that belongs to another operator, as in subject:(…); one group may sit inside.
const OTHER_GROUP = /(?:-|\b(?!(?:in|is|label):)\w+:)[({](?:[^(){}]|[({][^(){}]*[)}])*[)}]/gi
const SPAM_OR_TRASH =
  /(?:^|[\s({])(?:in|is|label):(?:[({][^(){}]*)?(?<![\w-])(?:anywhere|spam|trash)(?![\w/-])/i

/** Gmail leaves Spam and Trash out of a search that doesn't name them. */
const looksInSpamOrTrash = (query: string): boolean =>
  SPAM_OR_TRASH.test(
    query.replace(QUOTED_PLACE, '$1$2').replace(QUOTED, ' ').replace(OTHER_GROUP, ' ')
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
    ...(looksInSpamOrTrash(args.query) ? {} : { spamAndTrashLeftOut: true }),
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

const MESSAGE_FRAMING_CHARS = 400
const ATTACHMENT_LINE_CHARS = 250
const MIN_FIRST_TEXT_CHARS = 2_000
const HEADER_MAX_CHARS = 2_000

function clipHeader(value: string | undefined): string {
  const text = value ?? ''
  return text.length > HEADER_MAX_CHARS
    ? `${sliceAtCodeUnitLimit(text, HEADER_MAX_CHARS)} (cut)`
    : text
}

const attachmentUrl = (messageId: string, attachmentId: string) =>
  `${GMAIL}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`

async function gmailAttachmentData(
  api: GoogleApi,
  messageId: string,
  attachmentId: string
): Promise<string> {
  const answer = await api.get(
    'gmail',
    attachmentUrl(messageId, attachmentId),
    parseGoogleJson(AttachmentSchema)
  )
  return answer.data
}

/** The message's text from its body parts, any of which Gmail may store behind an attachment id. */
export async function gmailBodyText(
  api: GoogleApi,
  message: Message,
  options: { preserveWhitespace?: boolean; format?: GmailBodyFormat } = {}
): Promise<string> {
  const { format = 'plain' } = options
  const plainVersions: PlainVersions | undefined = format === 'plain' ? undefined : new Map()
  const textOf = async (part: Part): Promise<string> => {
    const { data, attachmentId } = part.body ?? {}
    const stored =
      !data && attachmentId ? await gmailAttachmentData(api, message.id, attachmentId) : data
    return partText(part, stored, format === 'html')
  }
  const chosen: { text: string; groups: Part[][] }[] = []
  for (const part of bodyParts(message.payload, plainVersions)) {
    chosen.push({ text: await textOf(part), groups: plainVersions?.get(part) ?? [] })
  }
  const withText = new Set(chosen.flatMap(({ text, groups }) => (text.trim() ? groups : [])))
  const shown = new Set<Part[]>()
  const texts: string[] = []
  for (const { text, groups } of chosen) {
    // Image-only HTML converts to no text (raw `html` keeps its markup), so show the plain versions
    // it replaced here, where its section belongs.
    const textless = groups.filter((group) => group.length > 0 && !withText.has(group))
    if (textless.length === 0) {
      texts.push(text)
    }
    for (const group of textless) {
      if (!shown.has(group)) {
        shown.add(group)
        for (const part of group) {
          texts.push(await textOf(part))
        }
      }
    }
  }
  const text = texts.join('\n')
  return options.preserveWhitespace ? text : text.trim()
}

// 5,000 drafts; one further down is shown without its ref.
const DRAFT_PAGES = 10

/** Adds each draft's ref. A message doesn't name its draft, so the drafts list is read until each is found. */
async function addDraftRefs(api: GoogleApi, views: GmailMessageView[]): Promise<void> {
  const wanted = new Map(views.filter((view) => view.draft).map((view) => [view.ref, view]))
  let pageToken: string | undefined
  for (let page = 0; wanted.size > 0 && page < DRAFT_PAGES; page++) {
    const url = new URL(`${GMAIL}/drafts`)
    url.searchParams.set('maxResults', '500')
    url.searchParams.set('includeSpamTrash', 'true')
    if (pageToken) {
      url.searchParams.set('pageToken', pageToken)
    }
    const list = await api.get('gmail', url.toString(), parseGoogleJson(DraftListSchema))
    for (const draft of list.drafts) {
      const ref = `gmail:msg:${draft.message.id}`
      const view = wanted.get(ref)
      if (view) {
        view.draftRef = `gmail:draft:${draft.id}`
        wanted.delete(ref)
      }
    }
    pageToken = list.nextPageToken
    if (!pageToken) {
      return
    }
  }
}

/** A thread or message as text; `offset` pages through its bodies, oldest first. */
export async function readGmail(
  api: GoogleApi,
  args: { ref: string; offset?: number; format?: GmailBodyFormat }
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
      (attachments.length + (isDraft(message) ? 1 : 0)) * ATTACHMENT_LINE_CHARS
    const room = TOOL_TEXT_PAGE_CHARS - shown - framing
    // Once a message is shown, later ones start at their first character, so a full page stops
    // before fetching a body it would not show.
    if (views.length > 0 && room <= 0) {
      nextOffset = seen
      break
    }
    const body = await gmailBodyText(api, message, { format: args.format })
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
    views.push({
      ref: `gmail:msg:${message.id}`,
      ...(isDraft(message) || message.labelIds?.includes('SENT')
        ? {}
        : { senderCheck: gmailSenderCheck(message) }),
      ...(isDraft(message) ? { draft: true } : {}),
      ...(isDraft(message) && message.labelIds?.includes('TRASH') ? { draftInTrash: true } : {}),
      from: who.from,
      to: who.to,
      ...(who.cc ? { cc: who.cc } : {}),
      at: sentAt(message),
      body: text,
      ...(from > 0 || from + text.length < body.length
        ? { part: { from, to: from + text.length, of: body.length } }
        : {}),
      attachments
    })
  }
  // The ref is an extra: without it the mail still reads.
  await addDraftRefs(api, views).catch(() => undefined)
  return {
    account: api.email,
    ref: first ? `gmail:thread:${first.threadId}` : `gmail:${target.kind}:${target.id}`,
    subject: first ? (header(first, 'Subject') ?? '') : '',
    ...(args.format && args.format !== 'plain' ? { format: args.format } : {}),
    messages: views,
    ...(nextOffset !== undefined ? { nextOffset } : {})
  }
}

// Room for the JSON around an attachment's base64.
const ANSWER_JSON_BYTES = 64 * 1024
const ATTACHMENT_REF = new RegExp(`^gmail:att:([A-Za-z0-9]+):(?:[0-9.]+|${TOP_PART_ID})$`)

/** One attachment's bytes, found by its message and part (Gmail's own attachment ids change). */
export async function downloadGmailAttachment(
  api: GoogleApi,
  ref: string,
  { maxBytes = TOOL_DOWNLOAD_MAX_BYTES, timeoutMs }: GoogleDownloadLimits = {}
): Promise<GmailAttachment & { bytes: Buffer }> {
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
  const assertFits = (size: number): void => {
    if (size > maxBytes) {
      throw new GoogleToolError(
        `${attachment.name} is larger than ${formatMegabytes(maxBytes)}, more than Orca hands an agent at once; open it in Gmail.`
      )
    }
  }
  // Gmail may leave the size out, so the decoded bytes are checked too.
  assertFits(attachment.size ?? 0)
  if (!body.attachmentId) {
    const inline = Buffer.from(body.data ?? '', 'base64url')
    assertFits(inline.length)
    return { ...attachment, bytes: inline }
  }
  const answer = await api.bytes('gmail', attachmentUrl(messageId, body.attachmentId), {
    maxBytes,
    maxBodyBytes: Math.ceil((maxBytes * 4) / 3) + ANSWER_JSON_BYTES,
    timeoutMs
  })
  const bytes = await gmailAttachmentBytes(answer)
  if (!bytes) {
    throw new GoogleToolError('Google answered in a shape Orca does not understand.')
  }
  assertFits(bytes.length)
  return { ...attachment, bytes }
}
