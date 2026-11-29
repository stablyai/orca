import { describe, expect, it } from 'vitest'
import { chatOpenStillWanted, type ChatOpenView } from './chat-open-still-wanted'

const BOT_PAGE = 'folder:bot-home'
const THREAD_CHAT = { worktreeId: BOT_PAGE, sessionId: 'thread-chat' }
const view = (activeWorktreeId: string | null, tab: string | null): ChatOpenView => ({
  activeWorktreeId,
  focusedTabId: tab ? `tab-${tab}` : null,
  focusedSessionId: tab
})

describe('a thread-chat open still waiting on its host', () => {
  it('yields to Home picked on the same bot page since it began', () => {
    expect(
      chatOpenStillWanted(view(BOT_PAGE, 'side-chat'), view(BOT_PAGE, 'home'), THREAD_CHAT)
    ).toBe(false)
  })

  it('lands when nothing was picked, or when the pick was the chat itself', () => {
    expect(chatOpenStillWanted(view(BOT_PAGE, 'home'), view(BOT_PAGE, 'home'), THREAD_CHAT)).toBe(
      true
    )
    expect(
      chatOpenStillWanted(view(BOT_PAGE, 'home'), view(BOT_PAGE, 'thread-chat'), THREAD_CHAT)
    ).toBe(true)
  })

  it('still opens a chat asked for from another workspace', () => {
    expect(chatOpenStillWanted(view('repo::a', 'x'), view('repo::a', 'x'), THREAD_CHAT)).toBe(true)
  })
})
