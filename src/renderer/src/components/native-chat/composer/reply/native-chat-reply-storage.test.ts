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
  const KEY = 'orca.nativeChat.replyTargets.v1'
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
    localStorage.getItem('orca.nativeChat.replyTargets.v1') ?? '[]'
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
