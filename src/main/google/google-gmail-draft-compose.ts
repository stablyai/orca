// What a Gmail draft says before it is saved: a new message, a reply that stays in its thread, a
// forward with the original's files, or a revision that keeps what it isn't given.
import type { GmailDraftView } from '../../shared/google/google-write-types'
import { formatMegabytes, TOOL_DOWNLOAD_MAX_BYTES } from '../../shared/tool-output-limits'
import { GoogleToolError, parseGoogleJson, type GoogleApi } from './google-api-client'
import {
  attachmentsOf,
  header,
  MessageSchema,
  ThreadSchema,
  type Message
} from './google-gmail-message'
import {
  downloadGmailAttachment,
  GMAIL,
  GMAIL_CALLS_AT_ONCE,
  gmailBodyText,
  gmailRawPartContent
} from './google-gmail-read'
import { parseGmailRef } from './google-gmail-ref'
import { addressOf, type MimeAttachment, type MimeDraft } from './gmail-mime-message'
import { appendHtmlFragment, forwardedHtml, quotedHtml } from './gmail-html-body'
import { splitAddresses } from '../../shared/google/email-address-list'
import { mapWithConcurrencyUntilFailure } from '../../shared/concurrency/map-with-concurrency'

export type GmailDraftArgs = {
  to: string[]
  cc: string[]
  bcc: string[]
  subject?: string
  body?: string
  html?: string
  replyTo?: string
  replyAll?: boolean
  forward?: string
  draft?: string
  attachments: { name: string; data: string }[]
}

/** The message a reply or forward is about: the one named, or a thread's latest. */
async function originalMessage(api: GoogleApi, ref: string): Promise<Message> {
  const target = parseGmailRef(ref)
  if (target.kind === 'msg') {
    return api.get(
      'gmail',
      `${GMAIL}/messages/${target.id}?format=full`,
      parseGoogleJson(MessageSchema)
    )
  }
  const thread = await api.get(
    'gmail',
    `${GMAIL}/threads/${target.id}?format=full`,
    parseGoogleJson(ThreadSchema)
  )
  const latest = thread.messages.findLast((message) => !message.labelIds?.includes('DRAFT'))
  if (!latest) {
    throw new GoogleToolError('That thread has no message to answer.')
  }
  return latest
}

function quoted(message: Message, said: string): string {
  const when = header(message, 'Date') ?? ''
  const who = header(message, 'From') ?? ''
  return [
    `On ${when}, ${who} wrote:`,
    ...said.split('\n').map((line) => (line ? `> ${line}` : '>'))
  ].join('\n')
}

function forwarded(message: Message, body: string): string {
  return [
    '---------- Forwarded message ---------',
    `From: ${header(message, 'From') ?? ''}`,
    `Date: ${header(message, 'Date') ?? ''}`,
    `Subject: ${header(message, 'Subject') ?? ''}`,
    `To: ${header(message, 'To') ?? ''}`,
    ...(header(message, 'Cc') ? [`Cc: ${header(message, 'Cc')}`] : []),
    '',
    body
  ].join('\n')
}

const withPrefix = (prefix: RegExp, add: string, subject: string) =>
  prefix.test(subject) ? subject : `${add}${subject}`

/** Recipients without repeats or the account itself, in the order given. */
function people(entries: string[], except: Set<string>): string[] {
  const seen = new Set(except)
  return entries.filter((entry) => {
    const email = addressOf(entry)
    if (seen.has(email)) {
      return false
    }
    seen.add(email)
    return true
  })
}

async function savedAttachments(api: GoogleApi, message: Message): Promise<MimeAttachment[]> {
  const files = attachmentsOf(message)
  const total = files.reduce((sum, file) => sum + (file.size ?? 0), 0)
  if (total > TOOL_DOWNLOAD_MAX_BYTES) {
    throw new GoogleToolError(
      `Its attachments are over ${formatMegabytes(TOOL_DOWNLOAD_MAX_BYTES)} together; forward it from Gmail.`
    )
  }
  return mapWithConcurrencyUntilFailure(files, GMAIL_CALLS_AT_ONCE, async (file) => {
    const got = await downloadGmailAttachment(api, file.ref)
    return {
      name: got.name,
      ...(got.type ? { type: got.type } : {}),
      data: Buffer.from(got.data, 'base64')
    }
  })
}

/** RFC 5322 3.6.4: the parent's References, or else its In-Reply-To when that names one message, then its Message-ID. */
function replyReferences(parent: Message, messageId: string | undefined): string | undefined {
  const inReplyTo = header(parent, 'In-Reply-To')?.match(/<[^<>]+>/g)
  const ancestry = header(parent, 'References') || (inReplyTo?.length === 1 ? inReplyTo[0] : '')
  return [ancestry, messageId].filter(Boolean).join(' ') || undefined
}

export type Composed = { mime: MimeDraft; threadId?: string; kind: GmailDraftView['kind'] }

const hasNoRecipients = (args: GmailDraftArgs) =>
  args.to.length + args.cc.length + args.bcc.length === 0

export async function composeReply(api: GoogleApi, args: GmailDraftArgs): Promise<Composed> {
  const original = await originalMessage(api, args.replyTo ?? '')
  const me = api.email.toLowerCase()
  const sender = header(original, 'Reply-To') ?? header(original, 'From') ?? ''
  // Answering your own message goes back to the people it went to.
  const fromAddress = addressOf(header(original, 'From') ?? '')
  const fromMe = original.labelIds?.includes('SENT') === true || fromAddress === me
  // Drop the alias it was sent from only where the original supplies recipients, not from --to/--cc.
  const withoutSender = (entries: string[]) =>
    fromMe ? entries.filter((entry) => addressOf(entry) !== fromAddress) : entries
  const replyTo = withoutSender(splitAddresses(fromMe ? header(original, 'To') : sender))
  const everyone = args.replyAll
    ? withoutSender([
        ...(fromMe ? [] : splitAddresses(header(original, 'To'))),
        ...splitAddresses(header(original, 'Cc'))
      ])
    : []
  const subject = withPrefix(/^re:/i, 'Re: ', header(original, 'Subject') ?? '')
  if (args.subject !== undefined && args.subject.trim() !== subject) {
    throw new GoogleToolError(
      `A reply keeps the subject "${subject}" so it stays in its thread; drop --subject, or start a new draft without --reply-to.`
    )
  }
  const to = people([...replyTo, ...args.to], new Set([me]))
  const messageId = header(original, 'Message-ID')
  const references = replyReferences(original, messageId)
  const originalBody = await gmailBodyText(api, original)
  return {
    kind: 'reply',
    threadId: original.threadId,
    mime: {
      to,
      cc: people([...everyone, ...args.cc], new Set([me, ...to.map(addressOf)])),
      bcc: args.bcc,
      subject,
      ...(args.body !== undefined || args.html === undefined
        ? { body: [args.body ?? '', '', quoted(original, originalBody)].join('\n') }
        : {}),
      ...(args.html !== undefined
        ? { html: appendHtmlFragment(args.html, quotedHtml(original, originalBody)) }
        : {}),
      ...(messageId ? { inReplyTo: messageId } : {}),
      ...(references ? { references } : {}),
      attachments: []
    }
  }
}

export async function composeForward(api: GoogleApi, args: GmailDraftArgs): Promise<Composed> {
  if (hasNoRecipients(args)) {
    throw new GoogleToolError('Say who to forward it to with --to, --cc or --bcc.')
  }
  const original = await originalMessage(api, args.forward ?? '')
  const originalBody = await gmailBodyText(api, original)
  return {
    kind: 'forward',
    mime: {
      to: args.to,
      cc: args.cc,
      bcc: args.bcc,
      subject: args.subject ?? withPrefix(/^fwd?:/i, 'Fwd: ', header(original, 'Subject') ?? ''),
      ...(args.body !== undefined || args.html === undefined
        ? { body: [args.body ?? '', '', forwarded(original, originalBody)].join('\n') }
        : {}),
      ...(args.html !== undefined
        ? { html: appendHtmlFragment(args.html, forwardedHtml(original, originalBody)) }
        : {}),
      attachments: await savedAttachments(api, original)
    }
  }
}

/** A revision keeps the draft's recipients, subject, thread, body and files unless given new ones. */
export async function composeRevision(
  api: GoogleApi,
  args: GmailDraftArgs,
  existing: Message
): Promise<Composed> {
  const references = header(existing, 'References')
  const inReplyTo = header(existing, 'In-Reply-To')
  const replacing = args.body !== undefined || args.html !== undefined
  const existingPlain = replacing
    ? undefined
    : await gmailRawPartContent(api, existing, 'text/plain')
  const existingHtml = replacing ? undefined : await gmailRawPartContent(api, existing, 'text/html')
  const body = replacing
    ? args.body
    : existingPlain !== undefined
      ? existingPlain
      : existingHtml === undefined
        ? ''
        : undefined
  const html = replacing ? args.html : existingHtml
  return {
    kind: inReplyTo ? 'reply' : 'new',
    threadId: existing.threadId,
    mime: {
      to: args.to.length > 0 ? args.to : splitAddresses(header(existing, 'To')),
      cc: args.cc.length > 0 ? args.cc : splitAddresses(header(existing, 'Cc')),
      bcc: args.bcc.length > 0 ? args.bcc : splitAddresses(header(existing, 'Bcc')),
      subject: args.subject ?? header(existing, 'Subject') ?? '',
      ...(body !== undefined ? { body } : {}),
      ...(html !== undefined ? { html } : {}),
      ...(inReplyTo ? { inReplyTo } : {}),
      ...(references ? { references } : {}),
      attachments: await savedAttachments(api, existing)
    }
  }
}

export function composeNew(args: GmailDraftArgs): Composed {
  if (hasNoRecipients(args)) {
    throw new GoogleToolError('Say who it is to with --to, --cc or --bcc.')
  }
  if (!args.subject?.trim()) {
    throw new GoogleToolError('Give it a --subject.')
  }
  return {
    kind: 'new',
    mime: {
      to: args.to,
      cc: args.cc,
      bcc: args.bcc,
      subject: args.subject,
      ...(args.body !== undefined || args.html === undefined ? { body: args.body ?? '' } : {}),
      ...(args.html !== undefined ? { html: args.html } : {}),
      attachments: []
    }
  }
}
