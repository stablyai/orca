import { expect, it } from 'vitest'
import { GoogleToolError, type GoogleApi } from './google-api-client'
import { modifyGmail, saveGmailDraft, sendGmailDraft, trashGmailDraft } from './google-gmail-write'

function readOrThrow<T>(value: T | null): T {
  if (value === null) {
    throw new Error('unreadable fake response')
  }
  return value
}

function fakeGmail(labels: { id: string; name: string; type: string }[]) {
  const writes: { url: string; json?: unknown }[] = []
  const api: GoogleApi = {
    email: 'reader@example.com',
    get: async (_service, _url, read) => readOrThrow(read({ labels: [...labels] })),
    find: async () => null,
    send: async (_service, write, read) => {
      writes.push({ url: write.url, json: write.json })
      if (!write.url.endsWith('/labels')) {
        return readOrThrow(read(null))
      }
      const body = write.json
      const name = typeof body === 'object' && body && 'name' in body ? String(body.name) : ''
      // Gmail refuses a second label whose name matches case-insensitively.
      if (labels.some((label) => label.name.toLowerCase() === name.toLowerCase())) {
        throw new GoogleToolError('Google refused: Label name exists or conflicts', 409)
      }
      const label = { id: `Label_${labels.length}`, name, type: 'user' }
      labels.push(label)
      return readOrThrow(read(label))
    },
    bytes: async () => new Uint8Array()
  }
  return { api, writes }
}

// 'constructor' and '__proto__' are the lowercase keys a plain object inherits;
// 'toString' lowercases to 'tostring', so it pins the camelCase names too.
const OBJECT_PROPERTY_NAMES = ['constructor', '__proto__', 'toString']

it('removes custom labels named after Object properties and keeps the system aliases', async () => {
  const { api, writes } = fakeGmail([
    { id: 'Label_constructor', name: 'constructor', type: 'user' },
    { id: 'Label_proto', name: '__proto__', type: 'user' },
    { id: 'Label_toString', name: 'toString', type: 'user' }
  ])

  const result = await modifyGmail(api, {
    refs: ['gmail:msg:1234567890abcdef'],
    add: [],
    remove: [...OBJECT_PROPERTY_NAMES, 'TOSTRING', 'inbox', 'UNREAD', 'Starred', ' important ']
  })

  expect(result.created).toEqual([])
  expect(writes.filter((write) => write.url.endsWith('/labels'))).toHaveLength(0)
  expect(writes.at(-1)?.json).toMatchObject({
    removeLabelIds: [
      'Label_constructor',
      'Label_proto',
      'Label_toString',
      'Label_toString',
      'INBOX',
      'UNREAD',
      'STARRED',
      'IMPORTANT'
    ]
  })
})

it('refuses a label named in both --add and --remove before creating it', async () => {
  const { api, writes } = fakeGmail([])

  await expect(
    modifyGmail(api, {
      refs: ['gmail:msg:1234567890abcdef'],
      add: ['Follow Up'],
      remove: [' follow up ']
    })
  ).rejects.toThrow('"follow up" is in both --add and --remove; pick one.')
  expect(writes).toEqual([])
})

it('points --remove Spam at the label that takes mail out of Spam', async () => {
  const { api, writes } = fakeGmail([])

  await expect(
    modifyGmail(api, { refs: ['gmail:thread:1234567890abcdef'], add: [], remove: ['Spam'] })
  ).rejects.toThrow('use --add Inbox instead')
  expect(writes).toEqual([])
})

it.each([
  [['SPAM'], true],
  [['INBOX'], undefined]
])('tells a reply to mail in %s, linked by account address', async (labelIds, answersSpam) => {
  const original = {
    id: '1234567890abcdef',
    threadId: 'fedcba0987654321',
    labelIds,
    payload: { headers: [{ name: 'From', value: 'ada@example.net' }] }
  }
  const api: GoogleApi = {
    email: 'reader+mail@example.com',
    get: async (_service, _url, read) => readOrThrow(read(original)),
    find: async () => null,
    send: async (_service, _write, read) =>
      readOrThrow(read({ id: 'r-1', message: { id: 'd1', threadId: original.threadId } })),
    bytes: async () => new Uint8Array()
  }
  const view = await saveGmailDraft(api, {
    to: [],
    cc: [],
    bcc: [],
    attachments: [],
    body: 'Thanks',
    replyTo: 'gmail:msg:1234567890abcdef'
  })
  expect(view.answersSpam).toBe(answersSpam)
  // Gmail answers /mail/u/<email>/ with a 404.
  expect(view.link).toBe(
    'https://mail.google.com/mail/?authuser=reader%2Bmail%40example.com#drafts?compose=d1'
  )
})

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me'

it('keeps the latest MIME bytes and a Bcc missing from them when revising only the subject', async () => {
  const content = [
    'MIME-Version: 1.0',
    'Content-Type: multipart/related;',
    ' boundary="related"; start="<body@example.net>"',
    '',
    '--related',
    'Content-Type: text/html; charset=UTF-8',
    'Content-ID: <body@example.net>',
    '',
    '<b>Project update caf\xe9</b><img src="cid:chart@example.net">',
    'Subject: a body line',
    '--related',
    'Content-Type: image/png',
    'Content-ID: <chart@example.net>',
    'Content-Disposition: inline; filename="chart.png"',
    'Content-Transfer-Encoding: base64',
    '',
    'iVBORw0KGgo=',
    '--related--',
    ''
  ].join('\r\n')
  const headers =
    'From: alias@example.com\r\nTo: ada@example.net\r\nIn-Reply-To: <a@example.net>\r\nReferences: <b@example.net>\r\n <a@example.net>\r\n'
  const raw = Buffer.from(`${headers}sUbJeCt: Old\r\n subject\r\n${content}`, 'latin1').toString(
    'base64url'
  )
  const message = {
    id: '1234567890abcdef',
    threadId: 'fedcba0987654321',
    payload: {
      mimeType: 'multipart/related',
      headers: [
        { name: 'To', value: 'ada@example.net' },
        { name: 'Bcc', value: 'hidden@example.net' },
        { name: 'In-Reply-To', value: '<a@example.net>' },
        { name: 'Subject', value: 'Old subject' }
      ],
      parts: [
        {
          partId: '0',
          mimeType: 'text/html',
          body: { data: Buffer.from('<b>Project update</b>').toString('base64url') }
        },
        { partId: '1', mimeType: 'image/png', filename: 'chart.png', body: { data: 'iVBORw0KGgo' } }
      ]
    }
  }
  const beforeLastEdit = { ...message, id: 'stale', payload: { headers: [] } }
  const fullReads = [beforeLastEdit, message]
  let upload = ''
  const api: GoogleApi = {
    email: 'reader@example.com',
    get: async (_service, _url, read) =>
      readOrThrow(read({ id: 'r-1', message: { ...message, raw } })),
    find: async (_service, _url, read) =>
      readOrThrow(read({ id: 'r-1', message: fullReads.shift() })),
    send: async (_service, write, read) => {
      upload = Buffer.from(write.raw?.body ?? '').toString('latin1')
      return readOrThrow(read({ id: 'r-1', message: { ...message, id: 'revised' } }))
    },
    bytes: async () => new Uint8Array()
  }

  const result = await saveGmailDraft(api, {
    draft: 'gmail:draft:r-1',
    to: [],
    cc: [],
    bcc: [],
    attachments: [],
    subject: 'Plan revised'
  })

  expect(upload).toContain('{"id":"r-1","message":{"threadId":"fedcba0987654321"}}')
  // `content` opens with the last headers, so the edited ones land between it and its blank line.
  const [lastHeaders, ...body] = content.split('\r\n\r\n')
  const edited = 'Bcc: hidden@example.net\r\nSubject: Plan revised'
  expect(upload).toContain(
    `message/rfc822\r\n\r\n${headers}${[`${lastHeaders}\r\n${edited}`, ...body].join('\r\n\r\n')}\r\n--orca-`
  )
  expect(result).toMatchObject({
    subject: 'Plan revised',
    bcc: ['hidden@example.net'],
    kind: 'reply',
    attachments: ['chart.png'],
    threadRef: 'gmail:thread:fedcba0987654321'
  })
})

it.each(['gmail:msg:1234567890abcdef', 'gmail:thread:1234567890abcdef'])(
  'takes %s out of Spam, and leaves Trash alone, with --add Inbox',
  async (ref) => {
    const { api, writes } = fakeGmail([])
    await modifyGmail(api, { refs: [ref], add: ['Inbox'], remove: [] })
    expect(writes.map((write) => write.json)).toEqual([
      expect.objectContaining({ addLabelIds: ['INBOX'], removeLabelIds: ['SPAM'] })
    ])
  }
)

it('does not send a draft that is in Trash', async () => {
  const { api, writes } = fakeGmail([])
  const payload = { headers: [{ name: 'To', value: 'ada@example.net' }] }
  const message = { id: 'm1', threadId: 't1', labelIds: ['DRAFT', 'TRASH'], payload }
  api.find = async (_service, _url, read) => readOrThrow(read({ id: 'r-1', message }))
  await expect(sendGmailDraft(api, 'gmail:draft:r-1')).rejects.toThrow('in Trash')
  expect(writes).toEqual([])
})

it('says a draft it cannot find may be in another account', async () => {
  const { api } = fakeGmail([])
  for (const act of [sendGmailDraft, trashGmailDraft]) {
    await expect(act(api, 'gmail:draft:r-9')).rejects.toThrow(
      /^reader@example\.com has no such draft: .*another account/
    )
  }
})

it("moves a draft's current message to Trash, and nothing that is not a draft", async () => {
  const { api, writes } = fakeGmail([])
  const headers = [
    { name: 'To', value: 'ada@example.net' },
    { name: 'Subject', value: 'Plan' }
  ]
  api.find = async (_service, url, read) =>
    url.startsWith(`${GMAIL}/drafts/r-1?`)
      ? readOrThrow(
          read({ id: 'r-1', message: { id: 'm2', threadId: 't1', payload: { headers } } })
        )
      : null
  expect(await trashGmailDraft(api, 'gmail:draft:r-1')).toMatchObject({
    ref: 'gmail:draft:r-1',
    to: ['ada@example.net'],
    subject: 'Plan'
  })
  await expect(trashGmailDraft(api, '1234567890abcdef')).rejects.toThrow('has no such draft')
  await expect(trashGmailDraft(api, 'gmail:msg:m2')).rejects.toThrow("isn't a draft id")
  expect(writes.map((write) => write.url)).toEqual([`${GMAIL}/messages/m2/trash`])
})
