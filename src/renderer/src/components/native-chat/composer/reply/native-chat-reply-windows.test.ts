// @vitest-environment happy-dom
// Two windows share one localStorage, each with its own copy of the reply store. A save writes only
// the chats it changed over what storage holds, and a window takes the other's saves when storage
// tells it, so neither overwrites the other's replies. Each storage event carries the key's value just
// before and after the write it reports, captured at that write, and may arrive late.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as ReplyStoreModule from './native-chat-reply-target'
import type * as HandBackModule from '../../session/structured/delivery/structured-agent-session-message-hand-back'
import { withNativeChatReplyContext } from './native-chat-reply-quote'

type ReplyStore = typeof ReplyStoreModule
type HandBackWindow = ReplyStore & {
  /** The real path that returns a refused send's words to its box, in this window. */
  handBack: typeof HandBackModule.returnMessageToComposer
  draftText: (scopeKey: string) => string
}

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

/** A fresh window that also has the hand-back path, imported with its reply store. */
async function openHandBackWindow(): Promise<HandBackWindow> {
  const store = await openWindow()
  const { returnMessageToComposer } =
    await import('../../session/structured/delivery/structured-agent-session-message-hand-back')
  const { readNativeChatComposerDraft } =
    await import('../../drafts/native-chat-composer-draft-store')
  return {
    ...store,
    handBack: returnMessageToComposer,
    draftText: (scopeKey) => readNativeChatComposerDraft(scopeKey).text
  }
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

it.each(['send', 'cancel'] as const)(
  'a pick event that arrives after this window loaded and then %s that reply never brings it back',
  async (ending) => {
    const first = await openWindow()
    const second = await openWindow()
    // The pick is written before the second window first reads storage, and its event comes after.
    const late = saveIn(() => first.setNativeChatReplyTarget('agent-session:a', reply('old')))
    expect(second.readNativeChatReplyTarget('agent-session:a')?.id).toBe('old')
    const seen = vi.fn()
    second.subscribeToNativeChatReplyTarget('agent-session:a', seen)
    if (ending === 'send') {
      expect(second.settleNativeChatReplySend('agent-session:a', 'old')).toBe(true)
    } else {
      expect(second.cancelNativeChatReplyTarget('agent-session:a')).toBe(true)
    }
    seen.mockClear()
    late()
    expect(second.readNativeChatReplyTarget('agent-session:a')).toBeNull()
    expect(seen).not.toHaveBeenCalled()
    expect((await openWindow()).readNativeChatReplyTarget('agent-session:a')).toBeNull()
    // The next reply picked in the first window still shows here.
    saveIn(() => first.setNativeChatReplyTarget('agent-session:a', reply('next')))()
    expect(second.readNativeChatReplyTarget('agent-session:a')?.id).toBe('next')
  }
)

/** Clears storage as another window would and returns the event the other windows get for it. */
function clearIn(scope: 'whole storage' | 'reply key'): () => void {
  if (scope === 'reply key') {
    return saveIn(() => localStorage.removeItem(KEY))
  }
  localStorage.clear()
  return () => window.dispatchEvent(new StorageEvent('storage', { key: null }))
}

it.each(['whole storage', 'reply key'] as const)(
  'a clear of the %s drops the replies it cleared',
  async (scope) => {
    const first = await openWindow()
    first.setNativeChatReplyTarget('agent-session:a', reply('a'))
    const second = await openWindow()
    expect(second.readNativeChatReplyTarget('agent-session:a')?.id).toBe('a')
    clearIn(scope)()
    expect(second.readNativeChatReplyTarget('agent-session:a')).toBeNull()
  }
)

it.each(['whole storage', 'reply key'] as const)(
  'a late clear of the %s keeps a reply picked here since, which storage holds',
  async (scope) => {
    const first = await openWindow()
    first.setNativeChatReplyTarget('agent-session:a', reply('a'))
    const second = await openWindow()
    expect(second.readNativeChatReplyTarget('agent-session:a')?.id).toBe('a')
    const late = clearIn(scope)
    second.setNativeChatReplyTarget('agent-session:a', reply('b'))
    late()
    expect(second.readNativeChatReplyTarget('agent-session:a')?.id).toBe('b')
    expect((await openWindow()).readNativeChatReplyTarget('agent-session:a')?.id).toBe('b')
  }
)

it('with storage unreadable when an event arrives, a window still takes the change that event wrote', async () => {
  const first = await openWindow()
  const second = await openWindow()
  expect(second.readNativeChatReplyTarget('agent-session:a')).toBeNull()
  const event = saveIn(() => first.setNativeChatReplyTarget('agent-session:a', reply('a')))
  const real = localStorage
  vi.stubGlobal('localStorage', {
    getItem: () => {
      throw new DOMException('Blocked', 'SecurityError')
    },
    setItem: (key: string, value: string) => real.setItem(key, value),
    removeItem: (key: string) => real.removeItem(key)
  })
  try {
    event()
  } finally {
    vi.unstubAllGlobals()
  }
  expect(second.readNativeChatReplyTarget('agent-session:a')?.id).toBe('a')
})

/** A refused send in `win`: takes the reply it quoted as the send does, and returns its words. */
function sendQuoted(win: HandBackWindow, scopeKey: string, words: string) {
  const taken = win.readNativeChatReplyTarget(scopeKey)!
  const takenAt = win.nativeChatReplyCustody(scopeKey)
  const text = withNativeChatReplyContext(words, taken, 'Codex')
  expect(win.settleNativeChatReplySend(scopeKey, taken.id)).toBe(true)
  return {
    text,
    refused: () =>
      win.handBack(
        scopeKey,
        `returned-${taken.id}`,
        [{ type: 'text', text }],
        undefined,
        undefined,
        undefined,
        takenAt
      )
  }
}

const CHAT = 'agent-session:chat'

it.each(['pick', 'pick then cancel'] as const)(
  'a refused send handed back after another window’s %s keeps its quote in the words, never over that choice',
  async (choice) => {
    const first = await openWindow()
    saveIn(() => first.setNativeChatReplyTarget(CHAT, reply('a')))
    const second = await openHandBackWindow()
    expect(second.readNativeChatReplyTarget(CHAT)?.id).toBe('a')
    const send = sendQuoted(second, CHAT, 'Why?')
    if (choice === 'pick') {
      saveIn(() => first.setNativeChatReplyTarget(CHAT, reply('b')))()
    } else {
      saveIn(() => first.setNativeChatReplyTarget(CHAT, reply('b')))()
      saveIn(() => first.cancelNativeChatReplyTarget(CHAT))()
    }
    expect(send.refused()).toBe(true)
    expect(second.draftText(CHAT)).toBe(send.text)
    const expected = choice === 'pick' ? 'b' : undefined
    expect(second.readNativeChatReplyTarget(CHAT)?.id).toBe(expected)
    expect((await openWindow()).readNativeChatReplyTarget(CHAT)?.id).toBe(expected)
  }
)

it('a refused send handed back before another window’s newer pick arrives never saves over it', async () => {
  const first = await openWindow()
  saveIn(() => first.setNativeChatReplyTarget(CHAT, reply('a')))
  const second = await openHandBackWindow()
  expect(second.readNativeChatReplyTarget(CHAT)?.id).toBe('a')
  const send = sendQuoted(second, CHAT, 'Why?')
  const late = saveIn(() => first.setNativeChatReplyTarget(CHAT, reply('b')))
  expect(send.refused()).toBe(true)
  expect(second.draftText(CHAT)).toBe(send.text)
  late()
  expect(second.readNativeChatReplyTarget(CHAT)?.id).toBe('b')
  expect(first.readNativeChatReplyTarget(CHAT)?.id).toBe('b')
  expect((await openWindow()).readNativeChatReplyTarget(CHAT)?.id).toBe('b')
})

it('a refused send handed back with nothing decided since gets its quote back as the strip', async () => {
  const first = await openWindow()
  saveIn(() => first.setNativeChatReplyTarget(CHAT, reply('a')))
  const second = await openHandBackWindow()
  expect(second.readNativeChatReplyTarget(CHAT)?.id).toBe('a')
  const send = sendQuoted(second, CHAT, 'Why?')
  expect(send.refused()).toBe(true)
  expect(second.draftText(CHAT)).toBe('Why?')
  expect(second.readNativeChatReplyTarget(CHAT)).toMatchObject({
    messageId: '',
    excerpt: 'Reply a.'
  })
  expect((await openWindow()).readNativeChatReplyTarget(CHAT)?.excerpt).toBe('Reply a.')
})
