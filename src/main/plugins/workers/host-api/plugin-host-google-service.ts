import { z } from 'zod'
import { GoogleToolError, parseGoogleJson, type GoogleApi } from '../../../google/google-api-client'
import {
  attachmentsOf,
  bodyParts,
  header,
  MessageSchema,
  partText,
  type Message
} from '../../../google/google-gmail-message'
import { gmailBodyText, searchGmail, GMAIL } from '../../../google/google-gmail-read'
import { saveGmailDraft, trashGmailDraft } from '../../../google/google-gmail-write'
import { htmlToText } from '../../../google/google-html-text'
import type { PluginCapability } from '#shared/plugins/capabilities/plugin-capabilities'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { PluginGoogleAccounts } from './plugin-host-google-account'
import { PluginHostCallError } from './plugin-host-call-scope'
import {
  requireGoogleCalendarConfirmation,
  type PluginGoogleHostService
} from './plugin-host-google-binding'
import { createGoogleCalendarAdapters } from './plugin-host-google-calendar'

const MAX_TEXT = 16_000
const MAX_ATTACHMENT_BYTES = 256 * 1024
function text(value: string | undefined, max = MAX_TEXT): string {
  return sliceAtCodeUnitLimit(value ?? '', max)
}

function googleFailure(error: unknown): never {
  if (error instanceof GoogleToolError && error.status === 412) {
    throw new PluginHostCallError(
      'conflict',
      'Google Calendar changed after it was shown. Review and confirm again.'
    )
  }
  throw new PluginHostCallError('action_failed', 'Google could not complete the request')
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null) {
    // SAFETY: guarded as a non-null object; adapters read only known optional keys.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: guarded object read by key.
    return value as Record<string, unknown>
  }
  return {}
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String).slice(0, 100) : []
}

function messageSummary(message: Message): Record<string, unknown> {
  return {
    id: message.id,
    threadId: message.threadId,
    from: text(header(message, 'From'), 1024),
    to: text(header(message, 'To'), 1024),
    subject: text(header(message, 'Subject'), 1024),
    date: Number(message.internalDate ?? 0),
    snippet: text(htmlToText(message.snippet ?? ''), 2_000),
    labels: (message.labelIds ?? []).slice(0, 100).map((label) => text(label, 256)),
    hasAttachments: attachmentsOf(message).length > 0
  }
}

export function createPluginGoogleHostService(
  input: {
    accounts?: PluginGoogleAccounts
    now?: () => number
    accountRefKeyPath?: string
  } = {}
): PluginGoogleHostService {
  const accounts = input.accounts ?? new PluginGoogleAccounts({ keyPath: input.accountRefKeyPath })
  const now = input.now ?? Date.now
  const client = async (grant: PluginCapability, raw: unknown): Promise<GoogleApi> => {
    const id = String(record(raw).accountId ?? '')
    const { api } = await accounts.resolve(grant, id)
    return api
  }
  const readService: Omit<
    PluginGoogleHostService,
    | 'calendarList'
    | 'calendarListEvents'
    | 'calendarGetEvent'
    | 'calendarFreeBusy'
    | 'calendarCreateEvent'
    | 'calendarUpdateEvent'
    | 'calendarDeleteEvent'
    | 'calendarRespondEvent'
  > = {
    async accounts(ctx, grant) {
      return {
        accounts: (await accounts.list())
          .filter((account) => {
            const allowed = grant.scope?.accounts
            return (
              !allowed?.length ||
              allowed.some(
                (item) =>
                  item.toLowerCase() === account.id.toLowerCase() ||
                  item.toLowerCase() === account.email.toLowerCase()
              )
            )
          })
          .map((account) => ({
            ...account,
            services: account.services.filter((service) => {
              if (service === 'gmail') {
                return ['google:gmail:read', 'google:gmail:draft'].some((kind) =>
                  ctx.services.grantedCapabilities?.some((entry) => entry.kind === kind)
                )
              }
              if (service === 'calendar') {
                return ['google:calendar:read', 'google:calendar:write'].some((kind) =>
                  ctx.services.grantedCapabilities?.some((entry) => entry.kind === kind)
                )
              }
              return true
            })
          }))
      }
    },
    async gmailSearch(_ctx, grant, raw) {
      const p = record(raw)
      const api = await client(grant, p)
      if (grant.scope?.mail === 'inbox') {
        const label = typeof p.label === 'string' ? p.label.trim().toUpperCase() : ''
        const query = typeof p.query === 'string' ? p.query : ''
        if ((label && label !== 'INBOX') || /\b(?:in|label|is|category|filename):/i.test(query)) {
          throw new PluginHostCallError('not_permitted', 'mail scope only permits INBOX')
        }
      }
      const query = [
        typeof p.label === 'string' ? `label:${p.label}` : '',
        typeof p.query === 'string' ? p.query : ''
      ]
        .filter(Boolean)
        .join(' ')
      const searchQuery =
        grant.scope?.mail === 'inbox' ? [query, 'in:inbox'].filter(Boolean).join(' ') : query
      if (grant.scope?.mail === 'inbox' && query) {
        // A user query cannot narrow an inbox grant into another label or folder.
        const unsafe = /(?:^|\s)(?:-?in:|-?label:|-?is:|-?category:|-?filename:)/i.test(query)
        if (unsafe) {
          throw new PluginHostCallError('not_permitted', 'mail scope only permits INBOX')
        }
      }
      const result = await searchGmail(api, {
        query: searchQuery,
        limit: Math.min(typeof p.maxResults === 'number' ? p.maxResults : 20, 20),
        ...(typeof p.pageToken === 'string' ? { pageToken: p.pageToken } : {})
      }).catch(googleFailure)
      const messages = await Promise.all(
        result.threads.slice(0, 20).map(async (row) => {
          const id = row.ref.replace(/^gmail:thread:/, '')
          const message = await api
            .get(
              'gmail',
              `${GMAIL}/threads/${encodeURIComponent(id)}?format=metadata`,
              parseGoogleJson(z.object({ messages: z.array(MessageSchema).default([]) }))
            )
            .catch(googleFailure)
          const latest = message.messages.at(-1)
          if (
            grant.scope?.mail === 'inbox' &&
            latest &&
            !(latest.labelIds ?? []).some((label) => label.toUpperCase() === 'INBOX')
          ) {
            throw new PluginHostCallError('not_permitted', 'mail scope only permits INBOX')
          }
          return latest ? messageSummary(latest) : null
        })
      )
      return {
        messages: messages.filter((entry): entry is Record<string, unknown> => entry !== null),
        ...(result.nextPageToken ? { nextPageToken: result.nextPageToken } : {})
      }
    },
    async gmailGet(_ctx, grant, raw) {
      const p = record(raw)
      const api = await client(grant, p)
      const message = await api
        .get(
          'gmail',
          `${GMAIL}/messages/${encodeURIComponent(String(p.messageId ?? ''))}?format=full`,
          parseGoogleJson(MessageSchema)
        )
        .catch(googleFailure)
      if (
        grant.scope?.mail === 'inbox' &&
        !(message.labelIds ?? []).some((label) => label.toUpperCase() === 'INBOX')
      ) {
        throw new PluginHostCallError('not_permitted', 'mail scope only permits INBOX')
      }
      return {
        id: message.id,
        threadId: message.threadId,
        headers: {
          from: text(header(message, 'From'), 1024),
          to: text(header(message, 'To'), 1024),
          cc: text(header(message, 'Cc'), 1024),
          subject: text(header(message, 'Subject'), 1024),
          date: text(header(message, 'Date'), 1024)
        },
        text: text(await gmailBodyText(api, message).catch(googleFailure)),
        attachments: attachmentsOf(message)
          .slice(0, 100)
          .map((item) => ({
            id: item.ref,
            name: text(item.name, 512),
            ...(item.type ? { mimeType: text(item.type, 256) } : {}),
            ...(item.size === undefined ? {} : { size: item.size })
          }))
      }
    },
    async gmailGetAttachment(_ctx, grant, raw) {
      const p = record(raw)
      const api = await client(grant, p)
      const message = await api
        .get(
          'gmail',
          `${GMAIL}/messages/${encodeURIComponent(String(p.messageId ?? ''))}?format=full`,
          parseGoogleJson(MessageSchema)
        )
        .catch(googleFailure)
      if (
        grant.scope?.mail === 'inbox' &&
        !(message.labelIds ?? []).some((label) => label.toUpperCase() === 'INBOX')
      ) {
        throw new PluginHostCallError('not_permitted', 'mail scope only permits INBOX')
      }
      const attachment = attachmentsOf(message).find(
        (item) => item.ref === String(p.attachmentId ?? '')
      )
      if (!attachment) {
        throw new PluginHostCallError('action_failed', 'Gmail attachment was not found')
      }
      const part = bodyParts(message.payload).find(
        (entry) =>
          entry.body?.attachmentId === String(p.attachmentId ?? '') ||
          entry.filename === attachment.name
      )
      const textPart = part?.mimeType?.startsWith('text/') && part.body?.data ? part : undefined
      if ((attachment.size ?? 0) > MAX_ATTACHMENT_BYTES) {
        return {
          name: text(attachment.name, 512),
          ...(attachment.type ? { mimeType: text(attachment.type, 256) } : {}),
          size: attachment.size ?? 0
        }
      }
      const attachmentId = part?.body?.attachmentId
      const attachmentPart = attachmentId
        ? await api
            .bytes(
              'gmail',
              `${GMAIL}/messages/${encodeURIComponent(String(p.messageId ?? ''))}/attachments/${encodeURIComponent(attachmentId)}`,
              { maxBytes: MAX_ATTACHMENT_BYTES, maxBodyBytes: MAX_ATTACHMENT_BYTES }
            )
            .catch(googleFailure)
        : undefined
      const value = textPart
        ? await partText(textPart, textPart.body?.data).catch(googleFailure)
        : attachmentPart && part?.mimeType?.startsWith('text/')
          ? await partText(part, Buffer.from(attachmentPart).toString('base64url')).catch(
              googleFailure
            )
          : ''
      return {
        name: text(attachment.name, 512),
        ...(attachment.type ? { mimeType: text(attachment.type, 256) } : {}),
        size: attachment.size ?? 0,
        ...(textPart || attachmentPart ? { text: text(value) } : {})
      }
    },
    async gmailCreateDraft(_ctx, grant, raw) {
      const p = record(raw)
      const api = await client(grant, p)
      const draft = await saveGmailDraft(api, {
        to: strings(p.to),
        cc: strings(p.cc),
        bcc: strings(p.bcc),
        ...(typeof p.subject === 'string' ? { subject: p.subject } : {}),
        ...(typeof p.body === 'string' ? { body: p.body } : {}),
        ...(typeof p.replyTo === 'string' ? { replyTo: p.replyTo } : {}),
        attachments: []
      }).catch(googleFailure)
      return { draftId: draft.ref, messageId: draft.messageRef }
    },
    async gmailUpdateDraft(_ctx, grant, raw) {
      const p = record(raw)
      const api = await client(grant, p)
      const draft = await saveGmailDraft(api, {
        to: strings(p.to),
        cc: strings(p.cc),
        bcc: strings(p.bcc),
        ...(typeof p.subject === 'string' ? { subject: p.subject } : {}),
        ...(typeof p.body === 'string' ? { body: p.body } : {}),
        draft: String(p.draftId ?? ''),
        attachments: []
      }).catch(googleFailure)
      return { draftId: draft.ref, messageId: draft.messageRef }
    },
    async gmailDeleteDraft(_ctx, grant, raw) {
      const p = record(raw)
      const api = await client(grant, p)
      await trashGmailDraft(api, String(p.draftId ?? '')).catch(googleFailure)
      return { deleted: true }
    }
  }

  // SAFETY: readService covers every non-calendar member and the calendar factory covers the rest.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: composed facade methods are exhaustive.
  const service = {
    ...readService,
    ...createGoogleCalendarAdapters({
      client,
      account: async (grant, raw) => accounts.resolve(grant, String(record(raw).accountId ?? '')),
      confirm: (ctx, subject) => requireGoogleCalendarConfirmation(ctx, service, subject),
      now,
      googleFailure
    })
  } as PluginGoogleHostService
  return service
}
