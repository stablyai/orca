// Gmail writes for `orca gmail draft|send|archive|label|mark-read`. Mail is drafted first and sent
// as its own step; a reply stays in its thread, and a revised draft keeps what it doesn't change.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type {
  GmailDraftView,
  GmailModifyView,
  GmailSendView,
  GmailTrashDraftView
} from '#shared/google/google-write-types'
import { formatMegabytes, TOOL_DOWNLOAD_MAX_BYTES } from '#shared/tool-output-limits'
import {
  GoogleToolError,
  parseGoogleJson,
  type GoogleApi,
  type GoogleWrite
} from './google-api-client'
import {
  composeForward,
  composeNew,
  composeReply,
  composeRevision,
  revisionMail,
  type GmailDraftArgs
} from './google-gmail-draft-compose'
import { attachmentsOf, header, MessageSchema, type Message } from './google-gmail-message'
import { GMAIL, GMAIL_CALLS_AT_ONCE } from './google-gmail-read'
import { parseGmailRef } from './google-gmail-ref'
import { randomBytes } from 'node:crypto'
import { splitAddresses } from '#shared/google/email-address-list'
import { mapWithConcurrencyUntilFailure } from '#shared/concurrency/map-with-concurrency'
import { buildMimeMessage, reviseMimeHeaders } from './gmail-mime-message'

const UPLOAD = 'https://gmail.googleapis.com/upload/gmail/v1/users/me'

const DraftSchema = lazyZodSchema(() => z.object({ id: z.string(), message: MessageSchema }))
const RawDraftSchema = lazyZodSchema(() =>
  z.object({ message: z.object({ id: z.string(), raw: z.string().min(1) }) })
)
const SentSchema = lazyZodSchema(() => z.object({ id: z.string(), threadId: z.string() }))
const LabelSchema = lazyZodSchema(() =>
  z.object({ id: z.string(), name: z.string(), type: z.string().optional() })
)
const LabelsSchema = lazyZodSchema(() => z.object({ labels: z.array(LabelSchema).default([]) }))

/** `gmail:draft:<id>` as draft prints it, or a bare draft id. */
function parseDraftRef(ref: string): string {
  const trimmed = ref.trim()
  const id = /^gmail:draft:([A-Za-z0-9_-]+)$/.exec(trimmed)?.[1] ?? trimmed
  if (!/^[A-Za-z0-9_-]+$/.test(id)) {
    throw new GoogleToolError(
      `"${sliceAtCodeUnitLimit(trimmed, 80)}" isn't a draft id. Use the gmail:draft:… ref \`orca gmail draft\` prints.`
    )
  }
  return id
}

function draftUpload(
  draftId: string | undefined,
  threadId: string | undefined,
  mime: Buffer
): GoogleWrite {
  const boundary = `orca-${randomBytes(12).toString('hex')}`
  const metadata = {
    ...(draftId ? { id: draftId } : {}),
    message: threadId ? { threadId } : {}
  }
  const head = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    'Content-Type: message/rfc822',
    '',
    ''
  ].join('\r\n')
  return {
    method: draftId ? 'PUT' : 'POST',
    url: `${UPLOAD}/drafts${draftId ? `/${draftId}` : ''}?uploadType=multipart`,
    raw: {
      contentType: `multipart/related; boundary=${boundary}`,
      // Bytes, not text: a saved draft's MIME may hold content that is not UTF-8.
      body: Buffer.concat([Buffer.from(head), mime, Buffer.from(`\r\n--${boundary}--\r\n`)])
    }
  }
}

// Gmail answers /mail/u/<email>/ with a 404; authuser picks the account in any browser.
const draftLink = (email: string, messageId: string) =>
  `https://mail.google.com/mail/?authuser=${encodeURIComponent(email)}#drafts?compose=${messageId}`

async function readDraft(api: GoogleApi, id: string, format: 'full' | 'metadata') {
  const draft = await api.find(
    'gmail',
    `${GMAIL}/drafts/${id}?format=${format}`,
    parseGoogleJson(DraftSchema)
  )
  if (!draft) {
    throw new GoogleToolError(
      `${api.email} has no such draft: it was sent (\`orca gmail search "in:sent"\` shows what went out) or deleted, or it is in another account (--account).`
    )
  }
  return draft
}

type PreparedDraft = {
  write: GoogleWrite
  view: Pick<
    GmailDraftView,
    'to' | 'cc' | 'bcc' | 'subject' | 'attachments' | 'kind' | 'answersSpam'
  >
}

async function prepareHeaderRevision(
  api: GoogleApi,
  args: GmailDraftArgs,
  draftId: string,
  existing: Message
): Promise<PreparedDraft> {
  const { message } = await api.get(
    'gmail',
    `${GMAIL}/drafts/${draftId}?format=raw`,
    parseGoogleJson(RawDraftSchema)
  )
  // Gmail gives a draft a new message ID on each revision; the raw read is the later one.
  const current =
    message.id === existing.id ? existing : (await readDraft(api, draftId, 'full')).message
  if (current.id !== message.id) {
    throw new GoogleToolError(
      'The draft changed during this command; nothing was saved. Try again.'
    )
  }
  const mail = revisionMail(args, current)
  return {
    write: draftUpload(draftId, current.threadId, reviseMimeHeaders(message.raw, args, mail.bcc)),
    view: {
      ...mail,
      kind: header(current, 'In-Reply-To') ? 'reply' : 'new',
      attachments: attachmentsOf(current).map((file) => file.name)
    }
  }
}

/** Saves a new draft, or revises one with --draft; never sends. */
export async function saveGmailDraft(
  api: GoogleApi,
  args: GmailDraftArgs
): Promise<GmailDraftView> {
  if (args.replyTo && args.forward) {
    throw new GoogleToolError('Pick one: --reply-to answers a message, --forward passes it on.')
  }
  if (args.replyAll && !args.replyTo) {
    throw new GoogleToolError('--reply-all goes with --reply-to <message>.')
  }
  const draftId = args.draft === undefined ? undefined : parseDraftRef(args.draft)
  if (draftId && (args.replyTo || args.forward)) {
    throw new GoogleToolError(
      'A draft keeps what it answers or forwards; pass --draft with only the changes. To answer another message, save a new draft; if you made this one, move it to Trash with `orca gmail trash-draft`.'
    )
  }
  const existing = draftId ? await readDraft(api, draftId, 'full') : null
  const prepared =
    draftId && existing && args.body === undefined && args.attachments.length === 0
      ? await prepareHeaderRevision(api, args, draftId, existing.message)
      : await prepareDraftUpload(api, args, draftId, existing?.message)
  const saved = await api.send('gmail', prepared.write, parseGoogleJson(DraftSchema))
  return {
    ...prepared.view,
    account: api.email,
    ref: `gmail:draft:${saved.id}`,
    messageRef: `gmail:msg:${saved.message.id}`,
    threadRef: `gmail:thread:${saved.message.threadId}`,
    updated: draftId !== undefined,
    link: draftLink(api.email, saved.message.id)
  }
}

async function prepareDraftUpload(
  api: GoogleApi,
  args: GmailDraftArgs,
  draftId: string | undefined,
  existing: Message | undefined
): Promise<PreparedDraft> {
  const composed = existing
    ? await composeRevision(api, args, existing)
    : args.replyTo
      ? await composeReply(api, args)
      : args.forward
        ? await composeForward(api, args)
        : composeNew(args)
  const attachments = [
    ...composed.mime.attachments,
    ...args.attachments.map((file) => ({ name: file.name, data: Buffer.from(file.data, 'base64') }))
  ]
  const bytes = attachments.reduce((sum, file) => sum + file.data.length, 0)
  if (bytes > TOOL_DOWNLOAD_MAX_BYTES) {
    throw new GoogleToolError(
      `Attachments come to ${formatMegabytes(bytes)}; a draft from Orca takes up to ${formatMegabytes(TOOL_DOWNLOAD_MAX_BYTES)}. Share a Drive link instead.`
    )
  }
  const mime = { ...composed.mime, attachments }
  return {
    write: draftUpload(draftId, composed.threadId, Buffer.from(buildMimeMessage(mime))),
    view: {
      to: mime.to,
      cc: mime.cc,
      bcc: mime.bcc,
      subject: mime.subject,
      kind: composed.kind,
      ...(composed.answersSpam ? { answersSpam: true } : {}),
      attachments: attachments.map((file) => file.name)
    }
  }
}

const mailOf = (message: Message) => ({
  to: splitAddresses(header(message, 'To')),
  cc: splitAddresses(header(message, 'Cc')),
  bcc: splitAddresses(header(message, 'Bcc')),
  subject: header(message, 'Subject') ?? ''
})

/** Moves a draft to Trash, never deletes it; Gmail's Move to Inbox brings it back. */
export async function trashGmailDraft(api: GoogleApi, ref: string): Promise<GmailTrashDraftView> {
  const id = parseDraftRef(ref)
  // Every revision gives the draft a new message, so the current one is looked up.
  const { message } = await readDraft(api, id, 'metadata')
  await api.send(
    'gmail',
    { method: 'POST', url: `${GMAIL}/messages/${message.id}/trash` },
    () => true
  )
  return { account: api.email, ref: `gmail:draft:${id}`, ...mailOf(message) }
}

/** Sends a saved draft as it is. */
export async function sendGmailDraft(api: GoogleApi, ref: string): Promise<GmailSendView> {
  const id = parseDraftRef(ref)
  const { message } = await readDraft(api, id, 'metadata')
  if (message.labelIds?.includes('TRASH')) {
    throw new GoogleToolError(
      'That draft is in Trash, so it was not sent. Move to Inbox in Gmail brings it back.'
    )
  }
  const mail = mailOf(message)
  if (mail.to.length + mail.cc.length + mail.bcc.length === 0) {
    throw new GoogleToolError(
      'That draft has no recipients. Add them with `orca gmail draft --draft <ref> --to …`.'
    )
  }
  const sent = await api.send(
    'gmail',
    { method: 'POST', url: `${GMAIL}/drafts/send`, json: { id } },
    parseGoogleJson(SentSchema)
  )
  return {
    account: api.email,
    messageRef: `gmail:msg:${sent.id}`,
    threadRef: `gmail:thread:${sent.threadId}`,
    ...mail
  }
}

// Gmail's own labels, by the names people use for them.
const SYSTEM_LABELS = new Map([
  ['inbox', 'INBOX'],
  ['unread', 'UNREAD'],
  ['starred', 'STARRED'],
  ['important', 'IMPORTANT']
])

const labelKey = (name: string) => name.trim().toLowerCase()

async function labelIds(
  api: GoogleApi,
  names: string[],
  create: boolean,
  existing: z.infer<typeof LabelSchema>[]
): Promise<{ ids: string[]; created: string[] }> {
  const ids: string[] = []
  const created: string[] = []
  for (const raw of names) {
    const name = raw.trim()
    const key = labelKey(name)
    const system = SYSTEM_LABELS.get(key)
    const found =
      system ??
      existing.find((label) => label.name.toLowerCase() === key && label.type !== 'system')?.id
    if (found) {
      ids.push(found)
      continue
    }
    if (!create) {
      throw new GoogleToolError(`There is no Gmail label "${name}".`)
    }
    const made = await api.send(
      'gmail',
      {
        method: 'POST',
        url: `${GMAIL}/labels`,
        json: { name, labelListVisibility: 'labelShow', messageListVisibility: 'show' }
      },
      parseGoogleJson(LabelSchema)
    )
    ids.push(made.id)
    created.push(made.name)
    existing.push(made)
  }
  return { ids, created }
}

/** Adds and takes labels off threads or messages: archive is "take off Inbox", mark-read "Unread". */
export async function modifyGmail(
  api: GoogleApi,
  args: { refs: string[]; add: string[]; remove: string[] }
): Promise<GmailModifyView> {
  if (args.refs.length === 0) {
    throw new GoogleToolError('Name the mail: gmail:thread:… or gmail:msg:… refs.')
  }
  if (args.add.length + args.remove.length === 0) {
    throw new GoogleToolError('Say which labels to --add or --remove.')
  }
  const targets = args.refs.map(parseGmailRef)
  const names = [...args.add, ...args.remove]
  if (args.remove.some((name) => labelKey(name) === 'spam')) {
    throw new GoogleToolError(
      'To take mail out of Spam, use --add Inbox instead: it moves to the inbox.'
    )
  }
  if (names.some((name) => ['trash', 'spam'].includes(labelKey(name)))) {
    throw new GoogleToolError(
      "Orca doesn't move mail to Spam, or in or out of Trash; archive it, or use Gmail."
    )
  }
  const adding = new Set(args.add.map(labelKey))
  const both = args.remove.find((name) => adding.has(labelKey(name)))
  if (both !== undefined) {
    throw new GoogleToolError(`"${both.trim()}" is in both --add and --remove; pick one.`)
  }
  const existing = names.some((name) => !SYSTEM_LABELS.has(labelKey(name)))
    ? (await api.get('gmail', `${GMAIL}/labels`, parseGoogleJson(LabelsSchema))).labels
    : []
  // Removals resolve first so a missing one fails before --add creates any label.
  const remove = await labelIds(api, args.remove, false, existing)
  const add = await labelIds(api, args.add, true, existing)
  // Gmail can keep mail hidden in Spam after it gets the Inbox label.
  const outOfSpam = add.ids.includes('INBOX') ? ['SPAM'] : []
  const labels = { addLabelIds: add.ids, removeLabelIds: [...remove.ids, ...outOfSpam] }
  const messages = targets.filter((target) => target.kind === 'msg').map((target) => target.id)
  if (messages.length > 0) {
    await api.send(
      'gmail',
      { method: 'POST', url: `${GMAIL}/messages/batchModify`, json: { ids: messages, ...labels } },
      () => true
    )
  }
  // Threads have no batch call; a few at a time stays under Gmail's per-user rate limit.
  await mapWithConcurrencyUntilFailure(
    targets.filter((target) => target.kind === 'thread'),
    GMAIL_CALLS_AT_ONCE,
    (target) =>
      api.send(
        'gmail',
        { method: 'POST', url: `${GMAIL}/threads/${target.id}/modify`, json: labels },
        () => true
      )
  )
  return {
    account: api.email,
    refs: targets.map((target) => `gmail:${target.kind}:${target.id}`),
    added: args.add.map((name) => name.trim()),
    removed: args.remove.map((name) => name.trim()),
    created: add.created
  }
}
