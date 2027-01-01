// New mail since the last check, from Gmail's change history: a stored historyId moves forward each
// check. When Gmail no longer has that point (history expired, about a week but sometimes hours), the
// checker starts again from now and fires nothing old.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { mapWithConcurrencyUntilFailure } from '#shared/concurrency/map-with-concurrency'
import { foldSearchText } from '#shared/locale-lowercase-index'
import { parseGoogleJson, type GoogleApi } from './google-api-client'
import { header, MessageSchema, sentAt, type Message } from './google-gmail-message'
import { gmailSenderCheck } from './google-gmail-sender-check'
import { htmlToText } from './google-html-text'

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me'
// A check reads at most this many new messages; a flood past it is skipped, never queued.
export const MAX_NEW_MAIL_PER_CHECK = 50
const MAX_HISTORY_PAGES = 5
const MESSAGE_READS_AT_ONCE = 10
// Mail no rule should ever start on: the owner's own, unsent, junk or deleted.
const IGNORED_LABELS = new Set(['SENT', 'DRAFT', 'SPAM', 'TRASH', 'CHAT'])

const ProfileSchema = lazyZodSchema(() => z.object({ historyId: z.string() }))
const HistorySchema = lazyZodSchema(() =>
  z.object({
    historyId: z.string(),
    nextPageToken: z.string().optional(),
    history: z
      .array(
        z.object({
          messagesAdded: z
            .array(
              z.object({
                message: z.object({
                  id: z.string(),
                  threadId: z.string(),
                  labelIds: z.array(z.string()).optional()
                })
              })
            )
            .optional()
        })
      )
      .default([])
  })
)
const LabelsSchema = lazyZodSchema(() =>
  z.object({
    labels: z.array(z.object({ id: z.string(), name: z.string() })).default([])
  })
)

export type NewMail = {
  id: string
  threadId: string
  labelIds: string[]
  from: string
  to: string
  cc: string
  subject: string
  snippet: string
  at: number
  /** Gmail confirmed the From address's domain (gmailSenderCheck). */
  senderVerified: boolean
}

export type GmailChanges =
  | { kind: 'seeded'; historyId: string }
  | { kind: 'changes'; historyId: string; mail: NewMail[]; skipped: number }

/** Where history starts now: the mailbox's current point. */
export async function gmailHistoryNow(api: GoogleApi): Promise<string> {
  return (await api.get('gmail', `${GMAIL}/profile`, parseGoogleJson(ProfileSchema))).historyId
}

/** Mail added since `historyId`, oldest first; re-seeded (and nothing fired) when Gmail lost the point. */
export async function gmailChangesSince(api: GoogleApi, historyId: string): Promise<GmailChanges> {
  const added = new Map<string, { id: string; labelIds: string[] }>()
  let latest = historyId
  let pageToken: string | undefined
  for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
    const url = new URL(`${GMAIL}/history`)
    url.searchParams.set('startHistoryId', historyId)
    url.searchParams.set('historyTypes', 'messageAdded')
    url.searchParams.set('maxResults', '500')
    if (pageToken) {
      url.searchParams.set('pageToken', pageToken)
    }
    const answer = await api.find('gmail', url.toString(), parseGoogleJson(HistorySchema))
    if (!answer) {
      return { kind: 'seeded', historyId: await gmailHistoryNow(api) }
    }
    latest = answer.historyId
    for (const entry of answer.history) {
      for (const { message } of entry.messagesAdded ?? []) {
        added.set(message.id, { id: message.id, labelIds: message.labelIds ?? [] })
      }
    }
    pageToken = answer.nextPageToken
    if (!pageToken) {
      break
    }
  }
  const wanted = [...added.values()].filter(
    (entry) => !entry.labelIds.some((label) => IGNORED_LABELS.has(label))
  )
  const kept = wanted.slice(-MAX_NEW_MAIL_PER_CHECK)
  const read = await mapWithConcurrencyUntilFailure(kept, MESSAGE_READS_AT_ONCE, async ({ id }) => {
    const url = new URL(`${GMAIL}/messages/${id}`)
    url.searchParams.set('format', 'metadata')
    for (const name of ['From', 'To', 'Cc', 'Subject', 'Authentication-Results']) {
      url.searchParams.append('metadataHeaders', name)
    }
    // A message deleted since it arrived is gone, not an error.
    return api.find('gmail', url.toString(), parseGoogleJson(MessageSchema))
  })
  const mail = read
    .flatMap((message) => (message ? [newMailOf(message)] : []))
    .filter((entry) => !entry.labelIds.some((label) => IGNORED_LABELS.has(label)))
    .sort((a, b) => a.at - b.at)
  return {
    kind: 'changes',
    historyId: latest,
    mail,
    skipped: wanted.length - kept.length
  }
}

/** Label names to ids, exact and folded; an exact name wins over another label folded to it. */
export async function gmailLabelIds(api: GoogleApi): Promise<Map<string, string>> {
  const { labels } = await api.get('gmail', `${GMAIL}/labels`, parseGoogleJson(LabelsSchema))
  return new Map([
    ...labels.map((label): [string, string] => [foldSearchText(label.name), label.id]),
    ...labels.map((label): [string, string] => [label.name.toLowerCase(), label.id])
  ])
}

function newMailOf(message: Message): NewMail {
  return {
    id: message.id,
    threadId: message.threadId,
    labelIds: message.labelIds ?? [],
    from: header(message, 'From') ?? '',
    to: header(message, 'To') ?? '',
    cc: header(message, 'Cc') ?? '',
    subject: header(message, 'Subject') ?? '',
    snippet: htmlToText(message.snippet ?? ''),
    at: sentAt(message),
    senderVerified: gmailSenderCheck(message) !== null
  }
}
