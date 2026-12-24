// @vitest-environment happy-dom
import { act } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  beginBotItemQuestionOpen,
  targetBotItemQuestion,
  useBotItemQuestionChatTarget
} from '@/components/bots/items/bot-item-question-chat-target'
import type { NativeChatOlderPageResult } from '../history/native-chat-pagination'
import {
  releaseNativeChatViewTabs,
  writeNativeChatViewMemory
} from '../../pane/ownership/native-chat-view-memory'
import { begin, mount, tab } from './native-chat-question-history.test-support'

vi.mock('@/store', () => ({
  useAppStore: { getState: () => ({ unifiedTabsByWorktree: { 'folder:home': [{ id: 'tab' }] } }) }
}))
const notice = vi.spyOn(toast, 'info')
beforeEach(() => {
  releaseNativeChatViewTabs([tab.tabId])
  vi.useFakeTimers()
  notice.mockReset().mockImplementation(() => '')
})
afterEach(() => {
  vi.useRealTimers()
})

const activeTarget = () => useBotItemQuestionChatTarget.getState().target
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

function ask(): number {
  const requestId = beginBotItemQuestionOpen()
  targetBotItemQuestion({
    requestId,
    hostId: LOCAL_EXECUTION_HOST_ID,
    workspaceId: 'folder:home',
    sessionId: 'chat',
    tabId: 'tab',
    itemUid: 'item',
    questionId: 'question'
  })
  return requestId
}

it('restores the reading position once when the host never catches up', async () => {
  const chat = mount(false, false)
  const before = await begin(chat)
  expect(useBotItemQuestionChatTarget.getState().claimed).toBe(true)
  await advance(20_000)
  chat.rerender({ questionPresent: false, readCurrent: false })
  await advance(9_999)
  expect(activeTarget()).not.toBeNull()
  expect(chat.result.current.history.state).toBeNull()
  await advance(1)
  expect(activeTarget()).toBeNull()
  expect(chat.result.current.history.state).toBe(before)
  expect(chat.align).toHaveBeenCalledWith(expect.any(HTMLElement), 'start', 20)
  await advance(60_000)
  expect(notice).toHaveBeenCalledOnce()
})

it('stops the deadline once the host catches up', async () => {
  const chat = mount(false, false)
  chat.loadEarlier.mockImplementation(() => new Promise(() => {}))
  await begin(chat)
  await advance(29_999)
  chat.rerender({ questionPresent: false, readCurrent: true })
  await advance(2)
  expect(activeTarget()).not.toBeNull()
  expect(notice).not.toHaveBeenCalled()
})

it('gives a replacement question its own deadline', async () => {
  const chat = mount(false, false)
  const before = await begin(chat)
  await advance(20_000)
  let newer = 0
  act(() => {
    newer = ask()
  })
  await advance(29_999)
  expect(activeTarget()?.requestId).toBe(newer)
  await advance(1)
  expect(activeTarget()).toBeNull()
  expect(chat.result.current.history.state).toBe(before)
  expect(notice).toHaveBeenCalledOnce()
})

it.each(['hidden', 'remounted'])(
  'restores the reading position when a %s chat returns but never becomes readable',
  async (returned) => {
    const chat = mount(false, false)
    const before = await begin(chat)
    const unreadable = { questionPresent: false, readCurrent: false, readPhase: 'loading' } as const
    if (returned === 'hidden') {
      chat.rerender({ questionPresent: false, readCurrent: false, visible: false })
      await advance(60_000)
      expect(activeTarget()).not.toBeNull()
      chat.rerender(unreadable)
    } else {
      chat.remount(unreadable)
    }
    await advance(30_000)
    expect(activeTarget()).toBeNull()
    expect(chat.result.current.history.state).toBe(before)
    expect(notice).toHaveBeenCalledOnce()
  }
)

it.each([true, false])(
  'resumes a healthy search after a long look at a subagent sheet, question found: %s',
  async (found) => {
    const chat = mount(false, false)
    chat.loadEarlier.mockReturnValueOnce(new Promise(() => {}))
    const before = await begin(chat)
    chat.rerender({ questionPresent: false, readCurrent: true })
    await advance(0)
    expect(chat.loadEarlier).toHaveBeenCalledOnce()
    chat.rerender({ questionPresent: false, readCurrent: true, sheet: true })
    await advance(60_000)
    expect(activeTarget()).not.toBeNull()
    expect(notice).not.toHaveBeenCalled()
    chat.rerender({ questionPresent: found, readCurrent: true })
    await advance(0)
    if (found) {
      expect(chat.result.current.request.railJump?.botQuestion?.questionId).toBe('question')
      expect(notice).not.toHaveBeenCalled()
    } else {
      expect(chat.loadEarlier).toHaveBeenCalledTimes(2)
      expect(activeTarget()).toBeNull()
      expect(chat.result.current.history.state).toBe(before)
      expect(notice).toHaveBeenCalledOnce()
    }
  }
)

it('restarts the deadline when a subagent sheet closes over a chat still behind', async () => {
  const chat = mount(false, false)
  const before = await begin(chat)
  await advance(20_000)
  chat.rerender({ questionPresent: false, readCurrent: false, sheet: true })
  await advance(60_000)
  chat.rerender({ questionPresent: false, readCurrent: false })
  await advance(29_999)
  expect(activeTarget()).not.toBeNull()
  expect(notice).not.toHaveBeenCalled()
  await advance(1)
  expect(activeTarget()).toBeNull()
  expect(chat.result.current.history.state).toBe(before)
  expect(notice).toHaveBeenCalledOnce()
})

it('keeps searching when an unfinished bookmark restore becomes ready again', async () => {
  const chat = mount(false, true)
  chat.remount({ questionPresent: false, readCurrent: true, readPhase: 'loading' })
  writeNativeChatViewMemory(tab, 'reading-position:chat', { messageId: 'gone', offset: 0 })
  const page = Promise.withResolvers<NativeChatOlderPageResult>()
  chat.loadEarlier.mockResolvedValueOnce('failed').mockReturnValue(page.promise)
  chat.rerender({ questionPresent: false, readCurrent: true })
  await advance(0)
  expect(chat.loadEarlier).toHaveBeenCalledOnce()
  act(() => void ask())
  await advance(0)
  chat.rerender({ questionPresent: false, readCurrent: true, readPhase: 'loading' })
  chat.rerender({ questionPresent: false, readCurrent: true })
  await advance(0)
  page.resolve('exhausted')
  await advance(0)
  expect(activeTarget()).toBeNull()
  expect(notice).toHaveBeenCalledOnce()
})
