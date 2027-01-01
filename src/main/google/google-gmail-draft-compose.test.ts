import { expect, it } from 'vitest'
import { composeReply, composeRevision } from './google-gmail-draft-compose'
import type { GoogleApi } from './google-api-client'

const unexpected = async (): Promise<never> => {
  throw new Error('Unexpected call')
}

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


const revisionMessage = {
  id: '1234567890abcdef',
  threadId: 'fedcba0987654321',
  payload: {
    mimeType: 'multipart/alternative',
    headers: [
      { name: 'To', value: 'reader@example.com' },
      { name: 'Subject', value: 'Existing draft' }
    ],
    parts: [
      { mimeType: 'text/plain', body: { data: 'RXhpc3Rpbmc' } },
      { mimeType: 'text/html', body: { attachmentId: 'html-1' } }
    ]
  }
}

function revisionApi(): GoogleApi {
  return {
    email: 'reader@example.com',
    get: async (_service, url, read) => {
      const value = read(url.includes('/attachments/') ? { data: 'PHA+RXhpc3Rpbmc8L3A+' } : revisionMessage)
      if (value === null) throw new Error('Unexpected Gmail response shape')
      return value
    },
    find: unexpected,
    send: unexpected,
    bytes: unexpected
  }
}

it('preserves an existing HTML MIME part when revising without body input', async () => {
  const { mime } = await composeRevision(
    revisionApi(),
    { to: [], cc: [], bcc: [], attachments: [] },
    revisionMessage
  )
  expect(mime.html).toBe('<p>Existing</p>')
})

it('replaces an existing HTML MIME part when revision HTML is supplied', async () => {
  const { mime } = await composeRevision(
    revisionApi(),
    { to: [], cc: [], bcc: [], html: '<p>New</p>', attachments: [] },
    revisionMessage
  )
  expect(mime.html).toBe('<p>New</p>')
})
