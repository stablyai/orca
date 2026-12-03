import { expect, it } from 'vitest'
import { GoogleToolError, type GoogleApi } from './google-api-client'
import type { Message, Part } from './google-gmail-message'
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

function gmail(message: Message, body: string, fail = false, later: Message[] = []) {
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
        if (fail) {
          throw new GoogleToolError('Body unavailable', 503)
        }
        return checked(
          read({ data: Buffer.from(body).toString('base64url'), size: Buffer.byteLength(body) })
        )
      }
      return checked(
        read(
          url.includes('/threads/')
            ? { id: message.threadId, messages: [message, ...later] }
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

it('loads only selected external body text and preserves pagination and attachments', async () => {
  for (const [mimeType, body, expected] of [
    ['text/plain', 'Budget approved: €42.', 'Budget approved: €42.'],
    ['text/html', '<p>Budget <b>approved</b>: €42.</p>', 'Budget approved: €42.']
  ] as const) {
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
    expect(view.account).toBe('reader@example.com')
    expect(view.messages[0]?.body).toBe(expected)
    expect(view.messages[0]?.attachments[0]?.name).toBe('private.txt')
    expect(requested.filter((url) => url.includes('/attachments/'))).toHaveLength(1)
  }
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
  // An inline page must not fetch a later message's external body after its cursor is known.
  const inline = original({
    mimeType: 'text/plain',
    body: { data: Buffer.from(text).toString('base64url') }
  })
  const later = {
    ...original({ mimeType: 'text/plain', body: { attachmentId: 'body' } }),
    id: '7890abcdef123456'
  }
  const deferred = gmail(inline, '', true, [later])
  const page = await readGmail(deferred.api, { ref: `gmail:thread:${inline.threadId}` })
  expect(page.messages).toHaveLength(1)
  expect(page.nextOffset).toBeGreaterThan(0)
  expect(deferred.requested.some((url) => url.includes('/attachments/'))).toBe(false)
  // The existing reader prefers plain text; unavailable, unused HTML must not break that read.
  for (const externalPlain of [false, true]) {
    const body = 'The preferred plain body'
    const alternative = original({
      mimeType: 'multipart/alternative',
      parts: [
        {
          mimeType: 'text/plain',
          body: externalPlain
            ? { attachmentId: 'body' }
            : { data: Buffer.from(body).toString('base64url') }
        },
        {
          mimeType: 'text/html',
          body: externalPlain
            ? { data: Buffer.from('<p>Different HTML body</p>').toString('base64url') }
            : { attachmentId: 'body' }
        }
      ]
    })
    const chosen = gmail(alternative, body, !externalPlain)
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
    expect(chosen.requested.filter((url) => url.includes('/attachments/'))).toHaveLength(
      externalPlain ? 2 : 0
    )
  }
})

it('keeps external text when revising, replying and forwarding, and refuses unavailable bodies before saving', async () => {
  const message = original({ mimeType: 'text/plain', body: { attachmentId: 'body', size: 23 } })
  const body = 'Original report content'
  const defaults: GmailDraftArgs = { to: [], cc: [], bcc: [], attachments: [] }
  const cases: [GmailDraftArgs, string][] = [
    [{ ...defaults, draft: 'draft1', subject: 'Updated title' }, body],
    [
      { ...defaults, replyTo: `gmail:msg:${id}`, body: 'Thank you' },
      `Thank you\n\nOn Thu, 3 Dec 2026 09:00:00 +0000, sender@example.com wrote:\n> ${body}`
    ],
    [
      { ...defaults, forward: `gmail:msg:${id}`, to: ['next@example.com'] },
      `\n\n---------- Forwarded message ---------\nFrom: sender@example.com\nDate: Thu, 3 Dec 2026 09:00:00 +0000\nSubject: Quarterly report\nTo: reader@example.com\n\n${body}`
    ]
  ]
  for (const [args, expected] of cases) {
    const { api, saved } = gmail(message, body)
    expect((await saveGmailDraft(api, args)).account).toBe('reader@example.com')
    expect(saved).toEqual([expected])
    const failed = gmail(message, body, true)
    await expect(saveGmailDraft(failed.api, args)).rejects.toThrow('Body unavailable')
    expect(failed.saved).toEqual([])
  }
  const replaced = gmail(message, body, true)
  await saveGmailDraft(replaced.api, { ...defaults, draft: 'draft1', body: 'Explicit replacement' })
  expect(replaced.saved).toEqual(['Explicit replacement'])
  expect(replaced.requested).toEqual([])
})

it('defers a separate body when only the next message framing exceeds the page budget', async () => {
  const text = 'a'.repeat(15_600)
  const inline = original({
    mimeType: 'text/plain',
    body: { data: Buffer.from(text).toString('base64url') }
  })
  const body = 'Deferred report'
  const external = {
    ...original({ mimeType: 'text/plain', body: { attachmentId: 'body' } }),
    id: '7890abcdef123456'
  }
  const last = {
    ...original({
      mimeType: 'text/plain',
      body: { data: Buffer.from('Last report').toString('base64url') }
    }),
    id: 'abcdef1234567890'
  }
  const ref = `gmail:thread:${inline.threadId}`
  const deferred = gmail(inline, body, true, [external, last])
  const page = await readGmail(deferred.api, { ref })
  expect(page.messages.map((message) => message.body)).toEqual([text])
  expect(page.nextOffset).toBe(15_600)
  expect(deferred.requested.some((url) => url.includes('/attachments/'))).toBe(false)

  const resumed = gmail(inline, body, false, [external, last])
  const next = await readGmail(resumed.api, { ref, offset: page.nextOffset })
  expect(next.messages.map((message) => message.body)).toEqual([body, 'Last report'])
  expect(next.nextOffset).toBeUndefined()
  expect(resumed.requested.filter((url) => url.includes('/attachments/'))).toHaveLength(1)
  await expect(readGmail(deferred.api, { ref, offset: page.nextOffset })).rejects.toThrow(
    'Body unavailable'
  )

  // Skipping an external body still requires its decoded length to locate a later offset.
  const skipped = gmail(inline, body, false, [external, last])
  const tail = await readGmail(skipped.api, { ref, offset: 15_600 + body.length })
  expect(tail.messages.map((message) => message.body)).toEqual(['Last report'])
  expect(tail.nextOffset).toBeUndefined()
  expect(skipped.requested.filter((url) => url.includes('/attachments/'))).toHaveLength(1)
})
