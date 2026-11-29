// @vitest-environment happy-dom
// Two windows share one localStorage, each with its own copy of the reply store. A save writes only
// the chats it changed over what storage holds, and a window takes the other's saves when storage
// tells it, so neither overwrites the other's replies. Each storage event carries the key's value just
// before and after the write it reports, captured at that write, and may arrive late.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as ReplyStoreModule from './native-chat-reply-target'
import { withNativeChatReplyContext } from './native-chat-reply-quote'

type ReplyStore = typeof ReplyStoreModule

const KEY = 'orca.nativeChat.replyTargets.v2'
const reply = (id: string) => ({
  id,
  messageId: `m-${id}`,
  author: 'agent' as const,
  excerpt: `Reply ${id}.`
})

const windows: ReplyStore[] = []

/** A fresh window: its own module instance, over the shared storage. */
async function openWindow(): Promise<ReplyStore> {
  vi.resetModules()
  const store = await import('./native-chat-reply-target')
  windows.push(store)
  return store
}

/** Runs one window's save and returns the event the other windows get for it, built as the browser
 *  builds it: the key's value just before and just after that write. Delivering it later replays a
 *  late event, however storage has changed since. */
function saveIn(write: () => void): () => void {
  const oldValue = localStorage.getItem(KEY)
  write()
  const newValue = localStorage.getItem(KEY)
  return () => window.dispatchEvent(new StorageEvent('storage', { key: KEY, oldValue, newValue }))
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
  saveIn(() => first.cancelNativeChatReplyTarget('agent-session:a'))()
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
  saveIn(() => first.setNativeChatReplyTarget('agent-session:a', reply('a')))()
  expect(second.readNativeChatReplyTarget('agent-session:a')?.id).toBe('a')
  expect(seen).toHaveBeenCalled()
})

it.each(['send', 'cancel'] as const)(
  'a late event from an older save never replaces a reply picked here since, then the %s keeps the newer state',
  async (ending) => {
    const first = await openWindow()
    const second = await openWindow()
    expect(second.readNativeChatReplyTarget('agent-session:a')).toBeNull()
    // The first window picks; its event is held while the second window picks in the same chat and
    // in a chat the held snapshot never had.
    const late = saveIn(() => first.setNativeChatReplyTarget('agent-session:a', reply('old')))
    second.setNativeChatReplyTarget('agent-session:a', reply('new'))
    second.setNativeChatReplyTarget('agent-session:other', reply('other'))
    late()
    const shown = second.readNativeChatReplyTarget('agent-session:a')
    expect(shown?.id).toBe('new')
    expect(withNativeChatReplyContext('Why?', shown ?? reply('none'), 'Codex')).toContain(
      'Reply new.'
    )
    expect(second.readNativeChatReplyTarget('agent-session:other')?.id).toBe('other')
    if (ending === 'send') {
      expect(second.settleNativeChatReplySend('agent-session:a', 'new')).toBe(true)
    } else {
      expect(second.cancelNativeChatReplyTarget('agent-session:a')).toBe(true)
    }
    const reloaded = await openWindow()
    expect(reloaded.readNativeChatReplyTarget('agent-session:a')).toBeNull()
    expect(reloaded.readNativeChatReplyTarget('agent-session:other')?.id).toBe('other')
  }
)

it('a late event still brings a change to a chat this window has not touched since', async () => {
  const first = await openWindow()
  first.setNativeChatReplyTarget('agent-session:a', reply('a'))
  const second = await openWindow()
  expect(second.readNativeChatReplyTarget('agent-session:a')?.id).toBe('a')
  const late = saveIn(() => first.setNativeChatReplyTarget('agent-session:a', reply('b')))
  second.setNativeChatReplyTarget('agent-session:other', reply('other'))
  late()
  expect(second.readNativeChatReplyTarget('agent-session:a')?.id).toBe('b')
  expect(second.readNativeChatReplyTarget('agent-session:other')?.id).toBe('other')
})
