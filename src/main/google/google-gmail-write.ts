// Gmail writes for `orca gmail draft|send|archive|label|mark-read`. Mail is drafted first and sent
// as its own step; a reply stays in its thread, and a revised draft keeps what it doesn't change.
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type {
  GmailDraftView,
  GmailModifyView,
  GmailSendView,
  GmailTrashDraftView
} from '../../shared/google/google-write-types'
import { formatMegabytes, TOOL_DOWNLOAD_MAX_BYTES } from '../../shared/tool-output-limits'
import { GoogleToolError, parseGoogleJson, type GoogleApi } from './google-api-client'
import {
  composeForward,
  composeNew,
  composeReply,
  composeRevision,
  type GmailDraftArgs
} from './google-gmail-draft-compose'
import { header, MessageSchema, ThreadSchema } from './google-gmail-message'
import { GMAIL, GMAIL_CALLS_AT_ONCE } from './google-gmail-read'
import { parseGmailRef } from './google-gmail-ref'
import { randomBytes } from 'node:crypto'
import { splitAddresses } from '../../shared/google/email-address-list'
import { mapWithConcurrencyUntilFailure } from '../../shared/concurrency/map-with-concurrency'
import { buildMimeMessage } from './gmail-mime-message'

const UPLOAD = 'https://gmail.googleapis.com/upload/gmail/v1/users/me'

const DraftSchema = lazyZodSchema(() => z.object({ id: z.string(), message: MessageSchema }))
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

function multipartUpload(metadata: unknown, raw: string): { body: string; contentType: string } {
  const boundary = `orca-${randomBytes(12).toString('hex')}`
  return {
    contentType: `multipart/related; boundary=${boundary}`,
    body: [
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      JSON.stringify(metadata),
      `--${boundary}`,
      'Content-Type: message/rfc822',
      '',
      raw,
      `--${boundary}--`,
      ''
    ].join('\r\n')
  }
}

// Gmail answers /mail/u/<email>/ with a 404; authuser picks the account in any browser.
const draftLink = (email: string, messageId: string) =>
  `https://mail.google.com/mail/?authuser=${encodeURIComponent(email)}#drafts?compose=${messageId}`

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
      'A draft keeps what it answers or forwards; pass --draft with only the changes. To answer another message, save a new draft and move this one to Trash with `orca gmail trash-draft`.'
    )
  }
  const existing = draftId
    ? await api.find(
        'gmail',
        `${GMAIL}/drafts/${draftId}?format=full`,
        parseGoogleJson(DraftSchema)
      )
    : null
  if (draftId && !existing) {
    throw new GoogleToolError(
      'That draft is gone: it was sent or deleted. Start a new one without --draft.'
    )
  }
  const composed = existing
    ? await composeRevision(api, args, existing.message)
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
  const metadata = {
    ...(draftId ? { id: draftId } : {}),
    message: composed.threadId ? { threadId: composed.threadId } : {}
  }
  const upload = multipartUpload(metadata, buildMimeMessage(mime))
  const saved = await api.send(
    'gmail',
    {
      method: draftId ? 'PUT' : 'POST',
      url: `${UPLOAD}/drafts${draftId ? `/${draftId}` : ''}?uploadType=multipart`,
      raw: upload
    },
    parseGoogleJson(DraftSchema)
  )
  return {
    account: api.email,
    ref: `gmail:draft:${saved.id}`,
    messageRef: `gmail:msg:${saved.message.id}`,
    threadRef: `gmail:thread:${saved.message.threadId}`,
    to: mime.to,
    cc: mime.cc,
    bcc: mime.bcc,
    subject: mime.subject,
    kind: composed.kind,
    updated: draftId !== undefined,
    ...(composed.answersSpam ? { answersSpam: composed.answersSpam } : {}),
    attachments: attachments.map((file) => file.name),
    link: draftLink(api.email, saved.message.id)
  }
}

/** Moves a draft to Trash, never deletes it; revising it or Gmail's Move to Inbox brings it back. */
export async function trashGmailDraft(api: GoogleApi, ref: string): Promise<GmailTrashDraftView> {
  const id = parseDraftRef(ref)
  // Every revision gives the draft a new message, so the current one is looked up.
  const draft = await api.find(
    'gmail',
    `${GMAIL}/drafts/${id}?format=metadata`,
    parseGoogleJson(DraftSchema)
  )
  if (!draft) {
    throw new GoogleToolError('That draft is gone: it was already sent or deleted.')
  }
  await api.send(
    'gmail',
    { method: 'POST', url: `${GMAIL}/messages/${draft.message.id}/trash` },
    () => true
  )
  return {
    account: api.email,
    ref: `gmail:draft:${id}`,
    to: splitAddresses(header(draft.message, 'To')),
    cc: splitAddresses(header(draft.message, 'Cc')),
    bcc: splitAddresses(header(draft.message, 'Bcc')),
    subject: header(draft.message, 'Subject') ?? ''
  }
}

/** Sends a saved draft as it is. */
export async function sendGmailDraft(api: GoogleApi, ref: string): Promise<GmailSendView> {
  const id = parseDraftRef(ref)
  const draft = await api.find(
    'gmail',
    `${GMAIL}/drafts/${id}?format=metadata`,
    parseGoogleJson(DraftSchema)
  )
  if (!draft) {
    throw new GoogleToolError(
      'That draft is gone: it was already sent or deleted. `orca gmail search "in:sent"` shows what went out.'
    )
  }
  const to = splitAddresses(header(draft.message, 'To'))
  const cc = splitAddresses(header(draft.message, 'Cc'))
  const bcc = splitAddresses(header(draft.message, 'Bcc'))
  if (to.length + cc.length + bcc.length === 0) {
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
    to,
    cc,
    bcc,
    subject: header(draft.message, 'Subject') ?? ''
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

/** Whether all of a thread is in Trash; one mail or draft thrown away from a live thread stays there. */
async function isThreadInTrash(api: GoogleApi, id: string): Promise<boolean> {
  const { messages } = await api.get(
    'gmail',
    `${GMAIL}/threads/${id}?format=minimal`,
    parseGoogleJson(ThreadSchema)
  )
  return messages.every((message) => message.labelIds?.includes('TRASH'))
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
      'To take mail out of Spam, use --add Inbox instead of --remove Spam: Gmail moves it to the inbox.'
    )
  }
  if (names.some((name) => ['trash', 'spam'].includes(labelKey(name)))) {
    throw new GoogleToolError("Orca doesn't move mail to Trash or Spam; archive it instead.")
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
  // Gmail can keep mail hidden in Spam or Trash after it gets the Inbox label, so those come off too.
  const toInbox = add.ids.includes('INBOX')
  const labels = {
    addLabelIds: add.ids,
    removeLabelIds: toInbox ? [...remove.ids, 'SPAM'] : remove.ids
  }
  const outOfTrash = { ...labels, removeLabelIds: [...labels.removeLabelIds, 'TRASH'] }
  const messages = targets.filter((target) => target.kind === 'msg').map((target) => target.id)
  if (messages.length > 0) {
    await api.send(
      'gmail',
      {
        method: 'POST',
        url: `${GMAIL}/messages/batchModify`,
        json: { ids: messages, ...(toInbox ? outOfTrash : labels) }
      },
      () => true
    )
  }
  // Threads have no batch call; a few at a time stays under Gmail's per-user rate limit.
  await mapWithConcurrencyUntilFailure(
    targets.filter((target) => target.kind === 'thread'),
    GMAIL_CALLS_AT_ONCE,
    async (target) => {
      const json = toInbox && (await isThreadInTrash(api, target.id)) ? outOfTrash : labels
      await api.send(
        'gmail',
        { method: 'POST', url: `${GMAIL}/threads/${target.id}/modify`, json },
        () => true
      )
    }
  )
  return {
    account: api.email,
    refs: targets.map((target) => `gmail:${target.kind}:${target.id}`),
    added: args.add.map((name) => name.trim()),
    removed: args.remove.map((name) => name.trim()),
    created: add.created
  }
}
