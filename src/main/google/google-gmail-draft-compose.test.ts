import { expect, it } from 'vitest'
import {
  composeForward,
  composeNew,
  composeReply,
  composeRevision
} from './google-gmail-draft-compose'
import type { Message } from './google-gmail-message'
import { GoogleToolError, type GoogleApi } from './google-api-client'

const unexpected = async (): Promise<never> => {
  throw new Error('Unexpected call')
}

it('forwards many attachments without exceeding Gmail per-user concurrency', async () => {
  let active = 0
  const get: GoogleApi['get'] = async (_service, url, read) => {
    active++
    try {
      // Gmail answers 429 once a user has too many requests in flight.
      if (active > 10) {
        throw new GoogleToolError('Too many concurrent requests for user', 429)
      }
      await Promise.resolve()
      const value = read(
        url.includes('/attachments/')
          ? { data: 'aGVsbG8', size: 5 }
          : {
              id: '1234567890abcdef',
              threadId: 'fedcba0987654321',
              payload: {
                mimeType: 'multipart/mixed',
                parts: Array.from({ length: 12 }, (_, index) => ({
                  partId: String(index + 1),
                  filename: `part-${index + 1}.txt`,
                  mimeType: 'text/plain',
                  body: { attachmentId: `attachment-${index + 1}`, size: 5 }
                }))
              }
            }
      )
      if (value === null) {
        throw new Error('Unexpected Gmail response shape')
      }
      return value
    } finally {
      active--
    }
  }
  const api: GoogleApi = {
    email: 'sender@example.com',
    get,
    find: unexpected,
    send: unexpected,
    bytes: unexpected
  }

  const { mime } = await composeForward(api, {
    to: ['recipient@example.com'],
    cc: [],
    bcc: [],
    attachments: [],
    forward: 'gmail:msg:1234567890abcdef'
  })

  expect(mime.attachments).toHaveLength(12)
  expect(mime.attachments[0]).toEqual({
    name: 'part-1.txt',
    type: 'text/plain',
    data: Buffer.from('hello')
  })
  expect(mime.attachments[11]?.name).toBe('part-12.txt')
})

it('forwards attachments whose bytes Gmail returns in the part body', async () => {
  const inline = Buffer.from([0, 255, 1, 254])
  const remote = Buffer.from('remote contents')
  const get: GoogleApi['get'] = async (_service, url, read) => {
    const value = read(
      url.endsWith('/attachments/remote')
        ? { data: remote.toString('base64url') }
        : {
            id: '1234567890abcdef',
            threadId: 'fedcba0987654321',
            payload: {
              mimeType: 'multipart/mixed',
              parts: [
                { partId: '0', mimeType: 'text/plain', body: { data: 'SGVsbG8' } },
                {
                  partId: '1',
                  filename: 'inline.bin',
                  mimeType: 'application/octet-stream',
                  body: { data: inline.toString('base64url'), size: inline.length }
                },
                {
                  partId: '2',
                  filename: 'remote.txt',
                  mimeType: 'text/plain',
                  body: { attachmentId: 'remote', size: remote.length }
                },
                { partId: '3', filename: 'unavailable.txt', body: { size: 1 } }
              ]
            }
          }
    )
    if (value === null) {
      throw new Error('Unexpected Gmail response shape')
    }
    return value
  }
  const api: GoogleApi = {
    email: 'sender@example.com',
    get,
    find: unexpected,
    send: unexpected,
    bytes: unexpected
  }

  const { mime } = await composeForward(api, {
    to: ['recipient@example.com'],
    cc: [],
    bcc: [],
    attachments: [],
    forward: 'gmail:msg:1234567890abcdef'
  })

  expect(mime.attachments).toEqual([
    { name: 'inline.bin', type: 'application/octet-stream', data: inline },
    { name: 'remote.txt', type: 'text/plain', data: remote }
  ])
})

function replyApi(labelIds: string[], headers: Record<string, string>): GoogleApi {
  const message = {
    id: '1234567890abcdef',
    threadId: 'fedcba0987654321',
    labelIds,
    payload: {
      mimeType: 'text/plain',
      headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
      body: { data: 'SGVsbG8' }
    }
  }
  return {
    email: 'reader@example.com',
    get: async (_service, _url, read) => {
      const value = read(message)
      if (value === null) {
        throw new Error('Unexpected Gmail response shape')
      }
      return value
    },
    find: unexpected,
    send: unexpected,
    bytes: unexpected
  }
}

const sentFromAlias = replyApi(['SENT'], {
  From: 'ops@example.com',
  To: 'customer@example.net, ops@example.com',
  Cc: 'partner@example.net, ops@example.com, reader@example.com',
  Subject: 'Project update'
})

const reply = (api: GoogleApi, options: { replyAll?: boolean; to?: string[] } = {}) =>
  composeReply(api, {
    to: options.to ?? [],
    cc: [],
    bcc: [],
    attachments: [],
    replyAll: options.replyAll,
    replyTo: 'gmail:msg:1234567890abcdef'
  })

it('replies to sent alias mail to its original recipients', async () => {
  const { mime } = await reply(sentFromAlias)
  expect(mime.to).toEqual(['customer@example.net'])
  expect(mime.cc).toEqual([])
})

it('replies all to sent alias mail without the alias or the account', async () => {
  const { mime } = await reply(sentFromAlias, { replyAll: true })
  expect(mime.to).toEqual(['customer@example.net'])
  expect(mime.cc).toEqual(['partner@example.net'])
})

it('keeps an explicit --to naming the alias a sent message came from', async () => {
  const { mime } = await reply(sentFromAlias, { to: ['ops@example.com'] })
  expect(mime.to).toEqual(['customer@example.net', 'ops@example.com'])
})

it('replies to incoming mail through its Reply-To', async () => {
  const incoming = replyApi(['INBOX'], {
    From: 'external@example.net',
    'Reply-To': 'support@example.net',
    To: 'reader@example.com',
    Cc: 'partner@example.net',
    Subject: 'Project update'
  })
  const { mime } = await reply(incoming, { replyAll: true })
  expect(mime.to).toEqual(['support@example.net'])
  expect(mime.cc).toEqual(['partner@example.net'])
})

it.each([
  [
    'extends the parent References',
    { References: '<a@x> <b@x>', 'In-Reply-To': '<b@x>', 'Message-ID': '<c@x>' },
    '<c@x>',
    '<a@x> <b@x> <c@x>'
  ],
  [
    'falls back to a single parent In-Reply-To',
    { 'In-Reply-To': '<b@x> (sent by b)', 'Message-ID': '<c@x>' },
    '<c@x>',
    '<b@x> <c@x>'
  ],
  [
    'skips a parent In-Reply-To naming several messages',
    { 'In-Reply-To': '<a@x> <b@x>', 'Message-ID': '<c@x>' },
    '<c@x>',
    '<c@x>'
  ],
  [
    'keeps the ancestry of a parent without a Message-ID',
    { References: '<a@x> <b@x>' },
    undefined,
    '<a@x> <b@x>'
  ],
  ['adds nothing when the parent has no ancestry or Message-ID', {}, undefined, undefined]
])('%s', async (_name, headers: Record<string, string>, inReplyTo, references) => {
  const { mime } = await reply(
    replyApi(['INBOX'], { From: 'external@example.net', Subject: 'Hi', ...headers })
  )
  expect(mime.inReplyTo).toBe(inReplyTo)
  expect(mime.references).toBe(references)
})

it('replies all to the mailboxes inside recipient groups', async () => {
  const grouped = replyApi(['INBOX'], {
    From: 'sender@example.net',
    To: 'Team: reader@example.com, alice@example.com, bob@example.com;',
    Cc: 'Undisclosed recipients:;',
    Subject: 'Plan'
  })
  const { mime } = await reply(grouped, { replyAll: true })
  expect(mime.to).toEqual(['sender@example.net'])
  expect(mime.cc).toEqual(['alice@example.com', 'bob@example.com'])
})

const noRecipients = { to: [], cc: [], bcc: [], attachments: [] }
const forward = 'gmail:msg:1234567890abcdef'

it.each(['cc', 'bcc'] as const)(
  'saves new and forwarded drafts addressed only by %s',
  async (field) => {
    const only = { ...noRecipients, [field]: ['only@example.test'] }
    const drafted = composeNew({ ...only, subject: 'S' })
    const forwarded = await composeForward(replyApi([], {}), { ...only, forward })
    for (const { mime } of [drafted, forwarded]) {
      expect(mime.to).toEqual([])
      expect(mime[field]).toEqual(['only@example.test'])
    }
  }
)

it('refuses new and forwarded drafts with no recipients', async () => {
  expect(() => composeNew({ ...noRecipients, subject: 'S' })).toThrow(GoogleToolError)
  await expect(composeForward(replyApi([], {}), { ...noRecipients, forward })).rejects.toThrow(
    GoogleToolError
  )
})

it('composes HTML-only and combined new drafts', () => {
  const htmlOnly = composeNew({
    ...noRecipients,
    to: ['a@example.com'],
    subject: 'HTML',
    html: '<p>Hello</p>'
  })
  expect(htmlOnly.mime.body).toBeUndefined()
  expect(htmlOnly.mime.html).toBe('<p>Hello</p>')

  const both = composeNew({
    ...noRecipients,
    to: ['a@example.com'],
    subject: 'Both',
    body: 'Hello',
    html: '<p>Hello</p>'
  })
  expect(both.mime.body).toBe('Hello')
  expect(both.mime.html).toBe('<p>Hello</p>')
})

it('composes HTML-only and combined replies and forwards while fetching original body once', async () => {
  let bodyFetches = 0
  const message: Message = {
    id: '1234567890abcdef',
    threadId: 'fedcba0987654321',
    labelIds: ['INBOX'],
    payload: {
      mimeType: 'text/plain',
      headers: [
        { name: 'From', value: 'Alice <alice@example.com>' },
        { name: 'To', value: 'reader@example.com' },
        { name: 'Date', value: 'Mon, 1 Jan 2026' },
        { name: 'Subject', value: 'Plan & Budget' }
      ],
      body: { attachmentId: 'body-ext' }
    }
  }
  const api: GoogleApi = {
    email: 'reader@example.com',
    get: async (_service, url, read) => {
      if (url.includes('/attachments/body-ext')) {
        bodyFetches += 1
        return read({ data: Buffer.from('Original <script>').toString('base64url') })!
      }
      return read(message)!
    },
    find: unexpected,
    send: unexpected,
    bytes: unexpected
  }

  const replyHtmlOnly = await composeReply(api, {
    ...noRecipients,
    replyTo: forward,
    html: '<html><body><p>Sounds good.</p></body></html>'
  })
  expect(replyHtmlOnly.mime.body).toBeUndefined()
  expect(replyHtmlOnly.mime.html).toContain(
    '<p>Sounds good.</p>\n<div class="gmail_quote"><div>On Mon, 1 Jan 2026, Alice &lt;alice@example.com&gt; wrote:</div><blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">Original &lt;script&gt;</blockquote></div>\n</body>'
  )
  expect(bodyFetches).toBe(1)

  bodyFetches = 0
  const replyBoth = await composeReply(api, {
    ...noRecipients,
    replyTo: forward,
    body: 'Sounds good.',
    html: '<p>Sounds good.</p>'
  })
  expect(replyBoth.mime.body).toContain('Sounds good.\n\nOn Mon, 1 Jan 2026')
  expect(replyBoth.mime.html).toContain('Original &lt;script&gt;')
  expect(bodyFetches).toBe(1)

  bodyFetches = 0
  const forwardHtmlOnly = await composeForward(api, {
    ...noRecipients,
    to: ['bob@example.com'],
    forward,
    html: '<p>FYI</p>'
  })
  expect(forwardHtmlOnly.mime.body).toBeUndefined()
  expect(forwardHtmlOnly.mime.html).toContain('---------- Forwarded message ---------')
  expect(forwardHtmlOnly.mime.html).toContain('Subject: Plan &amp; Budget')
  expect(forwardHtmlOnly.mime.html).toContain('Original &lt;script&gt;')
  expect(bodyFetches).toBe(1)

  bodyFetches = 0
  const forwardBoth = await composeForward(api, {
    ...noRecipients,
    to: ['bob@example.com'],
    forward,
    body: 'FYI',
    html: '<p>FYI</p>'
  })
  expect(forwardBoth.mime.body).toContain('FYI\n\n---------- Forwarded message ---------')
  expect(forwardBoth.mime.html).toContain('<p>FYI</p>')
  expect(forwardBoth.mime.html).toContain('Original &lt;script&gt;')
  expect(bodyFetches).toBe(1)
})

it('preserves existing parts on metadata-only revisions and replaces cleanly when body or html is passed', async () => {
  const b64 = (text: string) => Buffer.from(text).toString('base64url')
  const headers = [
    { name: 'To', value: 'sam@example.com' },
    { name: 'Subject', value: 'Old subject' }
  ]
  const multipartDraft: Message = {
    id: 'm1',
    threadId: 't1',
    payload: {
      mimeType: 'multipart/alternative',
      headers,
      parts: [
        { mimeType: 'text/plain', body: { data: b64('  Keep plain  \n') } },
        { mimeType: 'text/html', body: { data: b64('<p>Keep <b>HTML</b></p>') } }
      ]
    }
  }
  const htmlOnlyDraft: Message = {
    id: 'm2',
    threadId: 't2',
    payload: {
      mimeType: 'text/html',
      headers,
      body: { data: b64('<p>Only HTML</p>') }
    }
  }
  const emptyDraft: Message = {
    id: 'm3',
    threadId: 't3',
    payload: { mimeType: 'multipart/mixed', headers, parts: [] }
  }
  const api: GoogleApi = {
    email: 'reader@example.com',
    get: unexpected,
    find: unexpected,
    send: unexpected,
    bytes: unexpected
  }

  const keptBoth = await composeRevision(
    api,
    { ...noRecipients, subject: 'New subject' },
    multipartDraft
  )
  expect(keptBoth.mime.body).toBe('  Keep plain  \n')
  expect(keptBoth.mime.html).toBe('<p>Keep <b>HTML</b></p>')

  const keptHtml = await composeRevision(
    api,
    { ...noRecipients, subject: 'New subject' },
    htmlOnlyDraft
  )
  expect(keptHtml.mime.body).toBeUndefined()
  expect(keptHtml.mime.html).toBe('<p>Only HTML</p>')

  const keptEmpty = await composeRevision(
    api,
    { ...noRecipients, subject: 'New subject' },
    emptyDraft
  )
  expect(keptEmpty.mime.body).toBe('')
  expect(keptEmpty.mime.html).toBeUndefined()

  const replacedWithHtml = await composeRevision(
    api,
    { ...noRecipients, html: '<p>New HTML only</p>' },
    multipartDraft
  )
  expect(replacedWithHtml.mime.body).toBeUndefined()
  expect(replacedWithHtml.mime.html).toBe('<p>New HTML only</p>')

  const replacedWithPlain = await composeRevision(
    api,
    { ...noRecipients, body: 'New plain only' },
    multipartDraft
  )
  expect(replacedWithPlain.mime.body).toBe('New plain only')
  expect(replacedWithPlain.mime.html).toBeUndefined()

  const replacedWithBoth = await composeRevision(
    api,
    { ...noRecipients, body: 'New plain', html: '<p>New HTML</p>' },
    multipartDraft
  )
  expect(replacedWithBoth.mime.body).toBe('New plain')
  expect(replacedWithBoth.mime.html).toBe('<p>New HTML</p>')
})
