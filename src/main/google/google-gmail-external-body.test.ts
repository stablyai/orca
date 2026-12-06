import { describe, expect, it } from 'vitest'
import { GoogleToolError, type GoogleApi } from './google-api-client'
import type { Message, Part } from './google-gmail-message'
import { TOOL_TEXT_PAGE_CHARS } from '../../shared/tool-output-limits'
import { readGmail } from './google-gmail-read'
import { saveGmailDraft, type GmailDraftArgs } from './google-gmail-write'

const id = '1234567890abcdef'
const original = (payload: Part): Message => ({
  id,
  threadId: 'fedcba0987654321',
  payload: {
    ...payload,
    headers: [
      { name: 'From', value: 'sender@example.com' },
      { name: 'To', value: 'reader@example.com' },
      { name: 'Subject', value: 'Quarterly report' },
      { name: 'Date', value: 'Thu, 3 Dec 2026 09:00:00 +0000' },
      { name: 'Message-ID', value: '<report@example.com>' }
    ]
  }
})

function gmail(
  message: Message,
  body: string,
  { failBody = false, laterMessages = [] }: { failBody?: boolean; laterMessages?: Message[] } = {}
) {
  const requested: string[] = []
  const saved: string[] = []
  const checked = <T>(value: T | null): T => {
    if (value === null) {
      throw new Error('Unexpected response shape')
    }
    return value
  }
  const api: GoogleApi = {
    email: 'reader@example.com',
    get: async (_service, url, read) => {
      requested.push(url)
      if (url.includes('/attachments/')) {
        if (!url.endsWith('/attachments/body')) {
          throw new Error('Fetched a named attachment')
        }
        if (failBody) {
          throw new GoogleToolError('Body unavailable', 503)
        }
        return checked(
          read({ data: Buffer.from(body).toString('base64url'), size: Buffer.byteLength(body) })
        )
      }
      return checked(
        read(
          url.includes('/threads/')
            ? { id: message.threadId, messages: [message, ...laterMessages] }
            : message
        )
      )
    },
    find: async (_service, _url, read) => checked(read({ id: 'draft1', message })),
    send: async (_service, write, read) => {
      const encoded = /Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/.exec(
        String(write.raw?.body)
      )?.[1]
      if (!encoded) {
        throw new Error('Expected the uploaded RFC 822 body')
      }
      saved.push(Buffer.from(encoded, 'base64').toString('utf8').replace(/\r\n/g, '\n'))
      return checked(read({ id: 'draft1', message }))
    },
    bytes: async () => {
      throw new Error('Unexpected byte download')
    }
  }
  return { api, requested, saved }
}

const attachmentRequests = (requested: string[]): string[] =>
  requested.filter((url) => url.includes('/attachments/'))
const encoded = (text: string): string => Buffer.from(text).toString('base64url')

describe('readGmail with separately stored bodies', () => {
  it.each([
    ['text/plain', 'Budget approved: €42.'],
    ['text/html', '<p>Budget <b>approved</b>: €42.</p>']
  ])('loads a %s body and leaves named attachments alone', async (mimeType, body) => {
    const message = original({
      mimeType: 'multipart/mixed',
      parts: [
        {
          partId: '0',
          mimeType,
          body: { data: '', attachmentId: 'body', size: Buffer.byteLength(body) }
        },
        {
          partId: '1',
          mimeType: 'text/plain',
          filename: 'private.txt',
          body: { attachmentId: 'file', size: 10 }
        }
      ]
    })
    const { api, requested } = gmail(message, body)
    const view = await readGmail(api, { ref: `gmail:msg:${id}` })
    expect(view.messages[0]?.body).toBe('Budget approved: €42.')
    expect(view.messages[0]?.attachments[0]?.name).toBe('private.txt')
    expect(attachmentRequests(requested)).toHaveLength(1)
  })

  it('pages through a long external body without splitting characters', async () => {
    const text = `Start ${'😀'.repeat(12_000)} End`
    const { api } = gmail(
      original({
        mimeType: 'text/plain',
        body: { attachmentId: 'body', size: Buffer.byteLength(text) }
      }),
      text
    )
    const first = await readGmail(api, { ref: `gmail:msg:${id}` })
    expect(first.nextOffset).toBeGreaterThan(0)
    const second = await readGmail(api, { ref: `gmail:msg:${id}`, offset: first.nextOffset })
    expect(first.messages[0]?.body + (second.messages[0]?.body ?? '')).toBe(text)
    expect(second.nextOffset).toBeUndefined()
  })

  it.each([
    ['cuts', `Start ${'😀'.repeat(12_000)} End`],
    ['fills', 'x'.repeat(TOOL_TEXT_PAGE_CHARS - 500)]
  ])(
    'does not fetch a later external body when the first message %s the page',
    async (_how, text) => {
      const inline = original({ mimeType: 'text/plain', body: { data: encoded(text) } })
      const later = {
        ...original({ mimeType: 'text/plain', body: { attachmentId: 'body' } }),
        id: '7890abcdef123456'
      }
      const deferred = gmail(inline, '', { failBody: true, laterMessages: [later] })
      const page = await readGmail(deferred.api, { ref: `gmail:thread:${inline.threadId}` })
      expect(page.messages).toHaveLength(1)
      expect(page.nextOffset).toBeGreaterThan(0)
      expect(attachmentRequests(deferred.requested)).toEqual([])
    }
  )
})

describe('the preferred plain body alongside an HTML alternative', () => {
  const body = 'The preferred plain body'
  it.each([
    ['inline plain, unavailable external HTML', false],
    ['external plain, inline HTML', true]
  ])('reads and revises with %s', async (_case, externalPlain) => {
    const alternative = original({
      mimeType: 'multipart/alternative',
      parts: [
        {
          mimeType: 'text/plain',
          body: externalPlain ? { attachmentId: 'body' } : { data: encoded(body) }
        },
        {
          mimeType: 'text/html',
          body: externalPlain
            ? { data: encoded('<p>Different HTML body</p>') }
            : { attachmentId: 'body' }
        }
      ]
    })
    const chosen = gmail(alternative, body, { failBody: !externalPlain })
    expect((await readGmail(chosen.api, { ref: `gmail:msg:${id}` })).messages[0]?.body).toBe(body)
    await saveGmailDraft(chosen.api, {
      to: [],
      cc: [],
      bcc: [],
      attachments: [],
      draft: 'draft1',
      subject: 'Changed title'
    })
    expect(chosen.saved).toEqual([body])
    expect(attachmentRequests(chosen.requested)).toHaveLength(externalPlain ? 2 : 0)
  })
})

describe('drafts from a message with a separately stored body', () => {
  const message = original({ mimeType: 'text/plain', body: { attachmentId: 'body', size: 23 } })
  const body = 'Original report content'
  const defaults: GmailDraftArgs = { to: [], cc: [], bcc: [], attachments: [] }
  const cases: [string, GmailDraftArgs, string][] = [
    ['revising', { ...defaults, draft: 'draft1', subject: 'Updated title' }, body],
    [
      'replying',
      { ...defaults, replyTo: `gmail:msg:${id}`, body: 'Thank you' },
      `Thank you\n\nOn Thu, 3 Dec 2026 09:00:00 +0000, sender@example.com wrote:\n> ${body}`
    ],
    [
      'forwarding',
      { ...defaults, forward: `gmail:msg:${id}`, to: ['next@example.com'] },
      `\n\n---------- Forwarded message ---------\nFrom: sender@example.com\nDate: Thu, 3 Dec 2026 09:00:00 +0000\nSubject: Quarterly report\nTo: reader@example.com\n\n${body}`
    ]
  ]

  it.each(cases)('keeps the external text when %s', async (_case, args, expected) => {
    const { api, saved } = gmail(message, body)
    await saveGmailDraft(api, args)
    expect(saved).toEqual([expected])
  })

  it.each(cases)('saves nothing when %s and the body is unavailable', async (_case, args) => {
    const failed = gmail(message, body, { failBody: true })
    await expect(saveGmailDraft(failed.api, args)).rejects.toThrow('Body unavailable')
    expect(failed.saved).toEqual([])
  })

  it('does not fetch the body when a revision replaces it', async () => {
    const replaced = gmail(message, body, { failBody: true })
    await saveGmailDraft(replaced.api, {
      ...defaults,
      draft: 'draft1',
      body: 'Explicit replacement'
    })
    expect(replaced.saved).toEqual(['Explicit replacement'])
    expect(replaced.requested).toEqual([])
  })

  it.each(['    if ready:\r\n        run()\r\n\r\n', '  \t\r\n'])(
    'keeps the whitespace of %j when revising',
    async (text) => {
      const { api, saved } = gmail(message, text)
      await saveGmailDraft(api, { ...defaults, draft: 'draft1', subject: 'Updated title' })
      expect(saved).toEqual([text.replace(/\r\n/g, '\n')])
    }
  )
})
