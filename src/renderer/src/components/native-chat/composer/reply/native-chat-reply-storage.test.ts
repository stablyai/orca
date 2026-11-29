// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest'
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
