import { expect, it } from 'vitest'
import { GoogleToolError, type GoogleApi } from './google-api-client'
import { modifyGmail } from './google-gmail-write'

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

it('creates a label named twice in one request once and applies it', async () => {
  const { api, writes } = fakeGmail([{ id: 'Label_existing', name: 'Existing', type: 'user' }])

  const result = await modifyGmail(api, {
    refs: ['gmail:msg:1234567890abcdef'],
    add: ['Project', ' project ', 'Existing'],
    remove: []
  })

  expect(result.created).toEqual(['Project'])
  expect(writes.filter((write) => write.url.endsWith('/labels'))).toHaveLength(1)
  expect(writes.at(-1)?.json).toMatchObject({
    addLabelIds: ['Label_1', 'Label_1', 'Label_existing']
  })
})

// 'constructor' and '__proto__' are the lowercase keys a plain object inherits;
// 'toString' lowercases to 'tostring', so it pins the camelCase names too.
const OBJECT_PROPERTY_NAMES = ['constructor', '__proto__', 'toString']

it('adds custom labels named after Object properties and keeps the system aliases', async () => {
  const { api, writes } = fakeGmail([
    { id: 'Label_constructor', name: 'constructor', type: 'user' },
    { id: 'Label_toString', name: 'toString', type: 'user' }
  ])

  const result = await modifyGmail(api, {
    refs: ['gmail:msg:1234567890abcdef'],
    add: [...OBJECT_PROPERTY_NAMES, ' Constructor ', 'INBOX', 'Unread', ' starred ', 'Important'],
    remove: []
  })

  expect(result.created).toEqual(['__proto__'])
  expect(writes.at(-1)?.json).toMatchObject({
    addLabelIds: [
      'Label_constructor',
      'Label_2',
      'Label_toString',
      'Label_constructor',
      'INBOX',
      'UNREAD',
      'STARRED',
      'IMPORTANT'
    ]
  })
})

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

// A missing 'toString' was already refused, since 'tostring' is not inherited.
it.each(['constructor', '__proto__'])(
  'refuses to remove a missing label named %s',
  async (name) => {
    const { api } = fakeGmail([])

    await expect(
      modifyGmail(api, { refs: ['gmail:msg:1234567890abcdef'], add: [], remove: [name] })
    ).rejects.toThrow(`There is no Gmail label "${name}".`)
  }
)

it.each([
  ['a missing label', 'Missing', 'There is no Gmail label "Missing".'],
  ['Trash', 'Trash', "Quibo doesn't move mail to Trash or Spam; archive it instead."]
])('creates no --add label when --remove names %s', async (_case, remove, error) => {
  const { api, writes } = fakeGmail([])

  await expect(
    modifyGmail(api, { refs: ['gmail:msg:1234567890abcdef'], add: ['Follow Up'], remove: [remove] })
  ).rejects.toThrow(error)
  expect(writes).toEqual([])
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
