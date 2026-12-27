import { expect, it } from 'vitest'
import { GoogleToolError, type GoogleApi } from './google-api-client'
import { modifyGmail, saveGmailDraft } from './google-gmail-write'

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
  [['SPAM'], 'gmail:msg:1234567890abcdef'],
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
