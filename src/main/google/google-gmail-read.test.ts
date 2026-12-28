import { describe, expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { gmailBodyText, readGmail, searchGmail } from './google-gmail-read'
import type { Message } from './google-gmail-message'

const threadId = 'abc123'
const emptyMessages: Message[] = Array.from({ length: 40 }, (_, index) => ({
  id: `e${index}`,
  threadId,
  payload: {
    partId: '0',
    mimeType: 'image/png',
    filename: 'image.png',
    body: { data: 'AA', size: 1 }
  }
}))
const textMessage = (id: string, text: string): Message => ({
  id,
  threadId,
  payload: { mimeType: 'text/plain', body: { data: Buffer.from(text).toString('base64url') } }
})

function fakeApi(respond: (url: string) => unknown): GoogleApi {
  const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
  return {
    email: 'reader@example.com',
    find: unexpected,
    send: unexpected,
    bytes: unexpected,
    get: async (_service, url, read) => {
      const value = read(respond(url))
      if (value === null) {
        throw new Error('Unexpected Gmail response shape')
      }
      return value
    }
  }
}

const threadApi = (messages: Message[]): GoogleApi => fakeApi(() => ({ id: threadId, messages }))

describe('readGmail', () => {
  const longText = `x${'😀'.repeat(12_000)}y`

  it.each([
    { shape: 'only empty bodies', prefix: '', suffix: '', count: 40 },
    {
      shape: 'text, empty bodies, split Unicode text',
      prefix: 'start',
      suffix: longText,
      count: 42
    },
    { shape: 'empty bodies, split Unicode text', prefix: '', suffix: longText, count: 41 }
  ])('pages through empty bodies exactly once: $shape', async ({ prefix, suffix, count }) => {
    const api = threadApi([
      ...(prefix ? [textMessage('start', prefix)] : []),
      ...emptyMessages,
      ...(suffix ? [textMessage('end', suffix)] : [])
    ])
    const bodies = new Map<string, string>()
    const attachments: string[] = []
    let offset = 0
    let done = false
    for (let page = 0; page < 60; page++) {
      const view = await readGmail(api, { ref: 'gmail:thread:abc123', offset })
      for (const message of view.messages) {
        expect(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(message.body)).toBe(false)
        bodies.set(message.ref, (bodies.get(message.ref) ?? '') + message.body)
        attachments.push(...message.attachments.map((attachment) => attachment.ref))
      }
      if (view.nextOffset === undefined) {
        done = true
        break
      }
      expect(view.nextOffset).toBeGreaterThan(offset)
      offset = view.nextOffset
    }
    expect(done).toBe(true)
    expect(bodies.size).toBe(count)
    expect(attachments).toHaveLength(40)
    expect(new Set(attachments).size).toBe(40)
    expect(bodies.get('gmail:msg:start') ?? '').toBe(prefix)
    expect(bodies.get('gmail:msg:end') ?? '').toBe(suffix)
  })
})

describe('readGmail on drafts', () => {
  it('adds no separator for an empty related root beside a plain section', async () => {
    const message = textMessage('d1', 'hello')
    const root = {
      mimeType: 'text/plain',
      headers: [{ name: 'Content-ID', value: '<root@x>' }],
      body: { size: 0 }
    }
    const related = {
      mimeType: 'multipart/related',
      headers: [{ name: 'Content-Type', value: 'multipart/related; start="<root@x>"' }],
      parts: [root]
    }
    const payload = { mimeType: 'multipart/mixed', parts: [related, message.payload!] }
    const body = await gmailBodyText(
      threadApi([]),
      { ...message, payload },
      { preserveWhitespace: true }
    )
    expect(body).toBe('hello')
  })

  const draft: Message = { ...textMessage('d1', 'See you Thursday'), labelIds: ['DRAFT'] }

  it('gives a draft its ref from any page of the drafts list', async () => {
    const api = fakeApi((url) => {
      const { pathname, searchParams } = new URL(url)
      if (!pathname.endsWith('/drafts')) {
        return { id: threadId, messages: [textMessage('m1', 'Thursday?'), draft] }
      }
      return searchParams.get('pageToken') === 'p2'
        ? { drafts: [{ id: 'r-7', message: { id: 'd1', threadId } }] }
        : { drafts: [{ id: 'r-1', message: { id: 'other', threadId } }], nextPageToken: 'p2' }
    })
    const view = await readGmail(api, { ref: 'gmail:thread:abc123' })
    expect(view.messages.map(({ draft, draftRef }) => ({ draft, draftRef }))).toEqual([
      { draft: undefined, draftRef: undefined },
      { draft: true, draftRef: 'gmail:draft:r-7' }
    ])
  })

  it('shows the mail when the drafts list fails', async () => {
    const api = fakeApi((url) => {
      if (new URL(url).pathname.endsWith('/drafts')) {
        throw new Error('Google says too many requests right now.')
      }
      return draft
    })
    const view = await readGmail(api, { ref: 'gmail:msg:d1' })
    expect(view.messages).toMatchObject([{ draft: true, body: 'See you Thursday' }])
    expect(view.messages[0]?.draftRef).toBeUndefined()
  })

  it('looks no draft up while none is on the page', async () => {
    const calls: string[] = []
    const api = fakeApi((url) => {
      calls.push(new URL(url).pathname)
      return { id: threadId, messages: [textMessage('m1', 'x'.repeat(40_000)), draft] }
    })
    const view = await readGmail(api, { ref: 'gmail:thread:abc123' })
    expect(view.nextOffset).toBeDefined()
    expect(calls.filter((path) => path.endsWith('/drafts'))).toEqual([])
  })

  it('stops looking for a draft after 10 pages', async () => {
    let pages = 0
    const api = fakeApi((url) =>
      new URL(url).pathname.endsWith('/drafts')
        ? { nextPageToken: ++pages < 20 ? `p${pages}` : undefined }
        : draft
    )
    await readGmail(api, { ref: 'gmail:msg:d1' })
    expect(pages).toBe(10)
  })

  it('finds the ref of a draft in Trash', async () => {
    const api = fakeApi((url) => {
      const { pathname, searchParams } = new URL(url)
      if (!pathname.endsWith('/drafts')) {
        return { ...draft, labelIds: ['DRAFT', 'TRASH'] }
      }
      return searchParams.get('includeSpamTrash') === 'true'
        ? { drafts: [{ id: 'r-7', message: { id: 'd1' } }] }
        : {}
    })
    const view = await readGmail(api, { ref: 'gmail:msg:d1' })
    expect(view.messages[0]).toMatchObject({ draftRef: 'gmail:draft:r-7', draftInTrash: true })
  })

  it('still marks a draft Gmail no longer lists', async () => {
    const api = fakeApi((url) => (new URL(url).pathname.endsWith('/drafts') ? {} : draft))
    const view = await readGmail(api, { ref: 'gmail:msg:d1' })
    expect(view.messages[0]).toMatchObject({ draft: true })
    expect(view.messages[0]?.draftRef).toBeUndefined()
  })
})

it.each([
  ['from:ada@example.com', true],
  ['subject:"in:anywhere"', true],
  ['from:ada@example.com -in:spam', true],
  ['from:ada@example.com -(in:spam OR in:trash)', true],
  ['label:spam-reports', true],
  ['from:ada@example.com in:anywhere', undefined],
  ['{in:spam in:trash} invoice', undefined],
  ['IN:Trash', undefined],
  ['in:"spam"', undefined],
  ['label:"spam" invoice', undefined],
  ['in:(spam OR trash)', undefined],
  ['in:(inbox OR spam)', undefined],
  ['in:("spam")', undefined],
  ['invoice -(from:(ada@example.com) OR in:spam)', true],
  ['subject:(in:spam)', true],
  ['subject:"offer in:spam"', true],
  ['label:"spam reports"', true]
])('says when %s left Spam and Trash out', async (query, leftOut) => {
  const view = await searchGmail(
    fakeApi(() => ({})),
    { query }
  )
  expect(view.spamAndTrashLeftOut).toBe(leftOut)
})
