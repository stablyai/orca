// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { withNativeChatReplyContext } from './native-chat-reply-quote'
import {
  NATIVE_CHAT_REPLY_TARGETS_MAX,
  nativeChatReplyTargetFromSentText,
  readNativeChatReplyTarget,
  releaseNativeChatReplyScope,
  resetNativeChatReplyTargetsForTests,
  setNativeChatReplyTarget
} from './native-chat-reply-target'

const reply = (id: string) => ({
  id,
  messageId: `m-${id}`,
  author: 'agent' as const,
  excerpt: 'Done.'
})

beforeEach(() => {
  localStorage.clear()
  resetNativeChatReplyTargetsForTests()
})
afterEach(() => vi.unstubAllGlobals())

const V1 = 'orca.nativeChat.replyTargets.v1'
const V2 = 'orca.nativeChat.replyTargets.v2'

/** Storage whose writes to the current key fail, as when the quota is full. */
function failingCurrentWrites(): void {
  const real = localStorage
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => real.getItem(key),
    removeItem: (key: string) => real.removeItem(key),
    setItem: (key: string, value: string) => {
      if (key === V2) {
        throw new DOMException('Quota exceeded', 'QuotaExceededError')
      }
      real.setItem(key, value)
    }
  })
}

it('a queued edit’s reply never pushes a chat’s reply out, in memory or in storage', () => {
  for (let index = 0; index < NATIVE_CHAT_REPLY_TARGETS_MAX; index += 1) {
    setNativeChatReplyTarget(`chat-${index}`, reply(`r${index}`))
  }
  setNativeChatReplyTarget('queued-edit:card', reply('edit'), {
    ephemeral: true
  })
  expect(readNativeChatReplyTarget('chat-0')?.id).toBe('r0')
  releaseNativeChatReplyScope('queued-edit:card')
  resetNativeChatReplyTargetsForTests()
  expect(readNativeChatReplyTarget('chat-0')?.id).toBe('r0')
})

it('opening and closing a queued edit’s reply writes nothing to storage', () => {
  setNativeChatReplyTarget('chat-a', reply('a'))
  const KEY = 'orca.nativeChat.replyTargets.v2'
  localStorage.setItem(KEY, 'unchanged')
  for (let round = 0; round < 3; round += 1) {
    setNativeChatReplyTarget('queued-edit:card', reply('edit'), {
      ephemeral: true
    })
    releaseNativeChatReplyScope('queued-edit:card')
  }
  expect(localStorage.getItem(KEY)).toBe('unchanged')
})

it('saving a chat’s reply while a queued edit is open stores only the chat’s', () => {
  setNativeChatReplyTarget('queued-edit:card', reply('edit'), {
    ephemeral: true
  })
  setNativeChatReplyTarget('chat-a', reply('a'))
  const stored: unknown = JSON.parse(
    localStorage.getItem('orca.nativeChat.replyTargets.v2') ?? '[]'
  )
  const keys = Array.isArray(stored)
    ? stored.map((entry: unknown) => (Array.isArray(entry) ? entry[0] : null))
    : null
  expect(keys).toEqual(['chat-a'])
})

it('removes records left by builds that linked a restored reply, and never reads them', () => {
  const sent = withNativeChatReplyContext('Why?', { author: 'agent', excerpt: 'Done.' }, 'Claude')
  for (const key of ['orca.nativeChat.replySources.v1', 'orca.nativeChat.replySources.v2']) {
    localStorage.setItem(key, JSON.stringify([['chat-a\n4:abc:def', 'm-old']]))
  }
  expect(nativeChatReplyTargetFromSentText(sent).target?.messageId).toBe('')
  readNativeChatReplyTarget('chat-a')
  expect(localStorage.getItem('orca.nativeChat.replySources.v1')).toBeNull()
  expect(localStorage.getItem('orca.nativeChat.replySources.v2')).toBeNull()
})

it('replies saved by a build that linked restored replies load as quotes only, beside a Reply picked since', () => {
  const owner = { workspaceId: 'ws-1', executionHostId: 'local' }
  // The old format can't tell a restored quote's matched id from a picked Reply's.
  localStorage.setItem(
    'orca.nativeChat.replyTargets.v1',
    JSON.stringify([
      [
        'agent-session:restored',
        { id: 'a', messageId: 'm-a', author: 'agent', agentLabel: 'Claude', excerpt: 'Done.' }
      ],
      [
        'agent-session:ambiguous',
        { id: 'b', messageId: 'orca:ambiguous-reply-source', author: 'agent', excerpt: 'Done.' }
      ],
      [
        'agent-session:own',
        { id: 'c', messageId: 'm-own', author: 'user', excerpt: 'My note.', owner }
      ],
      [
        'agent-session:picked-then',
        { id: 'd', messageId: 'm-d', author: 'agent', excerpt: 'Done.' }
      ]
    ])
  )
  // A Reply picked in this build, saved in the current format.
  localStorage.setItem(
    'orca.nativeChat.replyTargets.v2',
    JSON.stringify([
      ['agent-session:live', { id: 'e', messageId: 'm-live', author: 'agent', excerpt: 'Done.' }]
    ])
  )
  resetNativeChatReplyTargetsForTests()
  for (const scope of [
    'agent-session:restored',
    'agent-session:ambiguous',
    'agent-session:own',
    'agent-session:picked-then'
  ]) {
    expect(readNativeChatReplyTarget(scope)?.messageId).toBe('')
  }
  expect(readNativeChatReplyTarget('agent-session:own')).toMatchObject({
    author: 'user',
    excerpt: 'My note.',
    owner
  })
  expect(readNativeChatReplyTarget('agent-session:restored')?.agentLabel).toBe('Claude')
  expect(readNativeChatReplyTarget('agent-session:live')?.messageId).toBe('m-live')
  // Moved into the current format once, so a reload reads the same.
  expect(localStorage.getItem('orca.nativeChat.replyTargets.v1')).toBeNull()
  resetNativeChatReplyTargetsForTests()
  expect(readNativeChatReplyTarget('agent-session:restored')?.messageId).toBe('')
  expect(readNativeChatReplyTarget('agent-session:live')?.messageId).toBe('m-live')
})

it('keeps old-format replies until the current format holds them, so a failed write loses none', () => {
  localStorage.setItem(
    V1,
    JSON.stringify([
      ['agent-session:old', { id: 'a', messageId: 'm-a', author: 'agent', excerpt: 'Done.' }]
    ])
  )
  failingCurrentWrites()
  expect(readNativeChatReplyTarget('agent-session:old')?.excerpt).toBe('Done.')
  expect(localStorage.getItem(V1)).not.toBeNull()
  // A cold reload with storage writable again migrates it then.
  vi.unstubAllGlobals()
  resetNativeChatReplyTargetsForTests()
  expect(readNativeChatReplyTarget('agent-session:old')).toMatchObject({
    messageId: '',
    excerpt: 'Done.'
  })
  expect(localStorage.getItem(V1)).toBeNull()
  resetNativeChatReplyTargetsForTests()
  expect(readNativeChatReplyTarget('agent-session:old')).toMatchObject({
    messageId: '',
    excerpt: 'Done.'
  })
})

it('a later successful save in the same session finishes the move', () => {
  localStorage.setItem(
    V1,
    JSON.stringify([
      ['agent-session:old', { id: 'a', messageId: 'm-a', author: 'agent', excerpt: 'Done.' }]
    ])
  )
  failingCurrentWrites()
  readNativeChatReplyTarget('agent-session:old')
  vi.unstubAllGlobals()
  setNativeChatReplyTarget('agent-session:new', reply('n'))
  expect(localStorage.getItem(V1)).toBeNull()
  resetNativeChatReplyTargetsForTests()
  expect(readNativeChatReplyTarget('agent-session:old')?.excerpt).toBe('Done.')
  expect(readNativeChatReplyTarget('agent-session:new')?.messageId).toBe('m-n')
})

it('an unreadable old-format record never keeps current replies from loading', () => {
  localStorage.setItem(V1, '{not json')
  localStorage.setItem(
    V2,
    JSON.stringify([
      ['agent-session:live', { id: 'e', messageId: 'm-live', author: 'agent', excerpt: 'Done.' }]
    ])
  )
  expect(readNativeChatReplyTarget('agent-session:live')?.messageId).toBe('m-live')
})

it('the current format wins for a chat saved in both', () => {
  localStorage.setItem(
    V1,
    JSON.stringify([
      ['agent-session:both', { id: 'old', messageId: 'm-old', author: 'agent', excerpt: 'Old.' }]
    ])
  )
  localStorage.setItem(
    V2,
    JSON.stringify([
      ['agent-session:both', { id: 'new', messageId: 'm-new', author: 'agent', excerpt: 'New.' }]
    ])
  )
  expect(readNativeChatReplyTarget('agent-session:both')).toMatchObject({
    id: 'new',
    messageId: 'm-new',
    excerpt: 'New.'
  })
  resetNativeChatReplyTargetsForTests()
  expect(readNativeChatReplyTarget('agent-session:both')?.messageId).toBe('m-new')
})

it('loads at most the newest 30 chats across both formats, the current one last', () => {
  const entry = (scope: string) => [
    scope,
    { id: scope, messageId: `m-${scope}`, author: 'agent', excerpt: 'Done.' }
  ]
  localStorage.setItem(
    V1,
    JSON.stringify(Array.from({ length: 20 }, (_, index) => entry(`old-${index}`)))
  )
  localStorage.setItem(
    V2,
    JSON.stringify(Array.from({ length: 20 }, (_, index) => entry(`new-${index}`)))
  )
  expect(readNativeChatReplyTarget('old-9')).toBeNull()
  expect(readNativeChatReplyTarget('old-10')?.messageId).toBe('')
  expect(readNativeChatReplyTarget('new-0')?.messageId).toBe('m-new-0')
  // A cold reload reads the same chats the first read showed.
  resetNativeChatReplyTargetsForTests()
  expect(readNativeChatReplyTarget('old-9')).toBeNull()
  expect(readNativeChatReplyTarget('old-10')?.excerpt).toBe('Done.')
  expect(readNativeChatReplyTarget('new-19')?.messageId).toBe('m-new-19')
})

it('a retried move never writes an old-format reply over one another window saved meanwhile', () => {
  const real = localStorage
  real.setItem(
    V1,
    JSON.stringify([
      ['agent-session:both', { id: 'old', messageId: 'm-old', author: 'agent', excerpt: 'Old.' }]
    ])
  )
  failingCurrentWrites()
  expect(readNativeChatReplyTarget('agent-session:both')?.id).toBe('old')
  // Another window, whose writes succeed, picks a newer reply in the same chat.
  real.setItem(
    V2,
    JSON.stringify([
      ['agent-session:both', { id: 'new', messageId: 'm-new', author: 'agent', excerpt: 'New.' }]
    ])
  )
  vi.unstubAllGlobals()
  // This window's next save retries the move.
  setNativeChatReplyTarget('agent-session:mine', reply('m'))
  expect(localStorage.getItem(V1)).toBeNull()
  resetNativeChatReplyTargetsForTests()
  expect(readNativeChatReplyTarget('agent-session:both')).toMatchObject({
    id: 'new',
    messageId: 'm-new'
  })
  expect(readNativeChatReplyTarget('agent-session:mine')?.messageId).toBe('m-m')
})

it('a retried move never writes back a reply another window moved and then sent', () => {
  const real = localStorage
  real.setItem(
    V1,
    JSON.stringify([
      ['agent-session:sent', { id: 'old', messageId: 'm-old', author: 'agent', excerpt: 'Old.' }]
    ])
  )
  failingCurrentWrites()
  expect(readNativeChatReplyTarget('agent-session:sent')?.id).toBe('old')
  // Another window, whose writes succeed, finishes the move and then sends that reply.
  real.setItem(V2, JSON.stringify([]))
  real.removeItem(V1)
  vi.unstubAllGlobals()
  // This window's next save retries the move before that window's events arrive.
  setNativeChatReplyTarget('agent-session:mine', reply('m'))
  resetNativeChatReplyTargetsForTests()
  expect(readNativeChatReplyTarget('agent-session:sent')).toBeNull()
  expect(readNativeChatReplyTarget('agent-session:mine')?.messageId).toBe('m-m')
})
