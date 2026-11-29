// @vitest-environment happy-dom
// Two windows share one localStorage, each with its own copy of the reply store. A save writes only
// the chats it changed over what storage holds, and a window takes the other's saves when storage
// tells it, so neither overwrites the other's replies.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as ReplyStoreModule from './native-chat-reply-target'

type ReplyStore = typeof ReplyStoreModule

const KEY = 'orca.nativeChat.replyTargets.v2'
const reply = (id: string) => ({
  id,
  messageId: `m-${id}`,
  author: 'agent' as const,
  excerpt: 'Done.'
})

const windows: ReplyStore[] = []

/** A fresh window: its own module instance, over the shared storage. */
async function openWindow(): Promise<ReplyStore> {
  vi.resetModules()
  const store = await import('./native-chat-reply-target')
  windows.push(store)
  return store
}

/** What the browser does in every other window after one writes the key. */
function storageChangedElsewhere(): void {
  window.dispatchEvent(
    new StorageEvent('storage', { key: KEY, newValue: localStorage.getItem(KEY) })
  )
}

beforeEach(() => {
  localStorage.clear()
})
afterEach(() => {
  for (const store of windows.splice(0)) {
    store.resetNativeChatReplyTargetsForTests()
  }
})

it('replies picked in two windows for different chats both survive a reload', async () => {
  const first = await openWindow()
  const second = await openWindow()
  // Both windows have read storage before either picks.
  expect(first.readNativeChatReplyTarget('agent-session:a')).toBeNull()
  expect(second.readNativeChatReplyTarget('agent-session:b')).toBeNull()
  first.setNativeChatReplyTarget('agent-session:a', reply('a'))
  second.setNativeChatReplyTarget('agent-session:b', reply('b'))
  const reloaded = await openWindow()
  expect(reloaded.readNativeChatReplyTarget('agent-session:a')?.messageId).toBe('m-a')
  expect(reloaded.readNativeChatReplyTarget('agent-session:b')?.messageId).toBe('m-b')
})

it('a reply cancelled in one window is gone in the other, which never brings it back', async () => {
  const first = await openWindow()
  first.setNativeChatReplyTarget('agent-session:a', reply('a'))
  const second = await openWindow()
  expect(second.readNativeChatReplyTarget('agent-session:a')?.id).toBe('a')
  const takenAt = second.nativeChatReplyCustody('agent-session:a')
  first.cancelNativeChatReplyTarget('agent-session:a')
  storageChangedElsewhere()
  expect(second.readNativeChatReplyTarget('agent-session:a')).toBeNull()
  // A send in the second window that took the reply before the cancel cannot restore it.
  expect(second.restoreNativeChatReplyTarget('agent-session:a', reply('a'), takenAt)).toBe(false)
  // And its next save for another chat does not write the cancelled reply back.
  second.setNativeChatReplyTarget('agent-session:b', reply('b'))
  const reloaded = await openWindow()
  expect(reloaded.readNativeChatReplyTarget('agent-session:a')).toBeNull()
  expect(reloaded.readNativeChatReplyTarget('agent-session:b')?.id).toBe('b')
})

it('a reply picked in one window shows in the other', async () => {
  const first = await openWindow()
  const second = await openWindow()
  expect(second.readNativeChatReplyTarget('agent-session:a')).toBeNull()
  const seen = vi.fn()
  second.subscribeToNativeChatReplyTarget('agent-session:a', seen)
  first.setNativeChatReplyTarget('agent-session:a', reply('a'))
  storageChangedElsewhere()
  expect(second.readNativeChatReplyTarget('agent-session:a')?.id).toBe('a')
  expect(seen).toHaveBeenCalled()
})
