import { describe, expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { readGmail, searchGmail } from './google-gmail-read'
import type { Message, Part } from './google-gmail-message'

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

describe('readGmail formats', () => {
  const part = (mimeType: string, value: string) => ({
    mimeType,
    body: { data: Buffer.from(value).toString('base64url') }
  })
  const alternative = (plain: string, html: string): Message => ({
    id: 'm1',
    threadId,
    payload: {
      mimeType: 'multipart/alternative',
      parts: [part('text/plain', plain), part('text/html', html)]
    }
  })
  const read = async (message: Message, format?: 'plain' | 'html-text' | 'html') => {
    const view = await readGmail(threadApi([message]), { ref: 'gmail:thread:abc123', format })
    return { format: view.format, body: view.messages[0]?.body }
  }

  it('reads the HTML part on request when the plain one is a stub', async () => {
    const html = '<p>Ana &amp; Bo</p>'
    const message = alternative('See the HTML version.', html)
    expect(await read(message)).toEqual({ format: undefined, body: 'See the HTML version.' })
    expect(await read(message, 'html-text')).toEqual({ format: 'html-text', body: 'Ana & Bo' })
    expect(await read(message, 'html')).toEqual({ format: 'html', body: html })
  })

  it('falls back to the plain part when the HTML has no text', async () => {
    const imageOnly = alternative('just text', '<img src="cid:logo">')
    expect((await read(imageOnly, 'html-text')).body).toBe('just text')
    expect((await read(textMessage('m1', 'just text'), 'html')).body).toBe('just text')
  })

  const mixed = (...parts: Part[]): Message => ({
    id: 'm1',
    threadId,
    payload: { mimeType: 'multipart/mixed', parts }
  })
  const versions = (plain: string, html: string): Part => ({
    mimeType: 'multipart/alternative',
    parts: [part('text/plain', plain), part('text/html', html)]
  })

  it('keeps independent plain text beside an HTML version', async () => {
    const message = mixed(versions('Body', '<p>Rich body</p>'), part('text/plain', 'Footer'))
    expect((await read(message)).body).toBe('Body\nFooter')
    expect((await read(message, 'html-text')).body).toBe('Rich body\nFooter')
    expect((await read(message, 'html')).body).toBe('<p>Rich body</p>\nFooter')
  })

  it('falls back to the plain version of each section on its own', async () => {
    const footer: Part = {
      mimeType: 'multipart/mixed',
      parts: [part('text/plain', 'Footer')]
    }
    const image = '<img src="cid:logo">'
    const message = mixed(versions('Important body', image), footer)
    expect((await read(message)).body).toBe('Important body\nFooter')
    expect((await read(message, 'html-text')).body).toBe('Important body\nFooter')
    expect((await read(message, 'html')).body).toBe(`${image}\nFooter`)
  })

  it('keeps each section fallback inside an outer alternative', async () => {
    const image = '<img src="cid:logo">'
    const outer = (firstHtml: string, secondHtml: string, ...plain: Part[]): Message => ({
      id: 'm1',
      threadId,
      payload: {
        mimeType: 'multipart/alternative',
        parts: [
          ...plain,
          {
            mimeType: 'multipart/mixed',
            parts: [versions('First', firstHtml), versions('Second', secondHtml)]
          }
        ]
      }
    })
    const whole = part('text/plain', 'Whole')
    const rich = '<p>Rich second</p>'
    expect((await read(outer(image, rich), 'html-text')).body).toBe('First\nRich second')
    expect((await read(outer(image, rich, whole), 'html-text')).body).toBe('First\nRich second')
    expect((await read(outer(image, image), 'html-text')).body).toBe('First\nSecond')
    expect((await read(outer(image, image, whole), 'html-text')).body).toBe('Whole\nFirst\nSecond')
  })

  it('keeps plain text beside an HTML version inside an outer alternative', async () => {
    const outer = (html: string, ...plain: Part[]): Message => ({
      id: 'm1',
      threadId,
      payload: {
        mimeType: 'multipart/alternative',
        parts: [
          ...plain,
          {
            mimeType: 'multipart/mixed',
            parts: [versions('Body', html), part('text/plain', 'Footer')]
          }
        ]
      }
    })
    const image = '<img src="cid:logo">'
    const rich = '<p>Rich</p>'
    const whole = part('text/plain', 'Whole')
    expect((await read(outer(rich))).body).toBe('Body\nFooter')
    expect((await read(outer(rich), 'html-text')).body).toBe('Rich\nFooter')
    expect((await read(outer(rich), 'html')).body).toBe(`${rich}\nFooter`)
    expect((await read(outer(rich, whole), 'html-text')).body).toBe('Rich\nFooter')
    expect((await read(outer(image), 'html-text')).body).toBe('Body\nFooter')
    expect((await read(outer(image, whole), 'html-text')).body).toBe('Whole\nBody\nFooter')
  })

  it('keeps section order when every HTML version in an outer alternative is an image', async () => {
    const image = '<img src="cid:logo">'
    const sections: Part = {
      mimeType: 'multipart/mixed',
      parts: [versions('First', image), part('text/plain', 'Footer'), versions('Second', image)]
    }
    const outer = (...parts: Part[]): Message => ({
      id: 'm1',
      threadId,
      payload: { mimeType: 'multipart/alternative', parts }
    })
    expect((await read(outer(sections), 'html-text')).body).toBe('First\nFooter\nSecond')
    expect((await read(outer(part('text/plain', 'Whole'), sections), 'html-text')).body).toBe(
      'Whole\nFirst\nFooter\nSecond'
    )
  })

  it('still reads bare plain and HTML siblings as versions of one text', async () => {
    const message = mixed(
      versions('Body', '<img src="cid:logo">'),
      part('text/plain', 'Stub'),
      part('text/html', '<p>Rich</p>')
    )
    expect((await read(message, 'html-text')).body).toBe('Body\nRich')
  })
})

describe('readGmail on drafts', () => {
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
