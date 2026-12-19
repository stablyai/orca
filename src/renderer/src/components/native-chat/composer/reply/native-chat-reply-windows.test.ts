// @vitest-environment happy-dom
// Each window keeps its own unsent reply. Two windows share one localStorage and each gets the
// storage events the other's writes would raise, yet nothing one window does to its reply (pick,
// send, cancel, a send handed back) changes the other's, and a window opened later starts with none.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as ReplyStoreModule from './native-chat-reply-target'
import type * as HandBackModule from '../../session/structured/delivery/structured-agent-session-message-hand-back'
import { withNativeChatReplyContext } from './native-chat-reply-quote'

type ReplyWindow = typeof ReplyStoreModule & {
  handBack: typeof HandBackModule.returnMessageToComposer
}

const CHAT = 'agent-session:chat'
const reply = (id: string) => ({
  id,
  messageId: `m-${id}`,
  author: 'agent' as const,
  excerpt: `Reply ${id}.`
})

const windows: ReplyWindow[] = []

/** A fresh window: its own module instances over the shared storage. */
async function openWindow(): Promise<ReplyWindow> {
  vi.resetModules()
  const store = await import('./native-chat-reply-target')
  const { returnMessageToComposer } =
    await import('../../session/structured/delivery/structured-agent-session-message-hand-back')
  const win = { ...store, handBack: returnMessageToComposer }
  windows.push(win)
  return win
}

/** Runs `act` and raises, for every window, the storage events its writes would raise elsewhere. */
function inWindow(act: () => void): void {
  const before = new Map(Object.entries({ ...localStorage }))
  act()
  const keys = new Set([...before.keys(), ...Object.keys({ ...localStorage })])
  for (const key of keys) {
    const oldValue = before.get(key) ?? null
    const newValue = localStorage.getItem(key)
    if (oldValue !== newValue) {
      window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue }))
    }
  }
}

beforeEach(() => {
  localStorage.clear()
})
afterEach(() => {
  for (const win of windows.splice(0)) {
    win.resetNativeChatReplyTargetsForTests()
  }
})

it('one window’s pick, send, cancel and handed-back send never change another window’s reply', async () => {
  const first = await openWindow()
  const second = await openWindow()
  inWindow(() => second.setNativeChatReplyTarget(CHAT, reply('mine')))
  const unchanged = () => {
    expect(second.readNativeChatReplyTarget(CHAT)?.id).toBe('mine')
    expect(
      withNativeChatReplyContext('Why?', second.readNativeChatReplyTarget(CHAT)!, 'Codex')
    ).toContain('Reply mine.')
  }

  inWindow(() => first.setNativeChatReplyTarget(CHAT, reply('theirs')))
  unchanged()
  const takenAt = first.nativeChatReplyCustody(CHAT)
  const sent = withNativeChatReplyContext('Why?', first.readNativeChatReplyTarget(CHAT)!, 'Codex')
  inWindow(() => first.settleNativeChatReplySend(CHAT, 'theirs'))
  unchanged()
  inWindow(() =>
    first.handBack(
      CHAT,
      'returned',
      [{ type: 'text', text: sent }],
      undefined,
      undefined,
      undefined,
      undefined,
      takenAt
    )
  )
  expect(first.readNativeChatReplyTarget(CHAT)?.excerpt).toBe('Reply theirs.')
  unchanged()
  inWindow(() => first.cancelNativeChatReplyTarget(CHAT))
  unchanged()

  inWindow(() => second.settleNativeChatReplySend(CHAT, 'mine'))
  expect(second.readNativeChatReplyTarget(CHAT)).toBeNull()
  expect((await openWindow()).readNativeChatReplyTarget(CHAT)).toBeNull()
})
