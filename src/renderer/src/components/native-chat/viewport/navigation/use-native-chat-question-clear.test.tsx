// @vitest-environment happy-dom
import { act } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { useBotItemQuestionChatTarget } from '@/components/bots/items/bot-item-question-chat-target'
import {
  mount,
  startQuestion,
  old,
  clear,
  question
} from './native-chat-question-clear.test-support'

it('retains the ordinary live clear fade and conversation transition', async () => {
  const { chat } = mount()
  const before = chat.result.current.transcript.contextClear.conversationKey
  chat.rerender({ items: [old, clear, question] })
  expect(chat.result.current.transcript.contextClear.clearing).toBe(true)
  expect(chat.result.current.transcript.contextClear.conversationKey).toBe(before)
  await act(async () => {
    vi.advanceTimersByTime(149)
    await Promise.resolve()
  })
  expect(chat.result.current.transcript.contextClear.conversationKey).toBe(before)
  await act(async () => {
    vi.advanceTimersByTime(1)
    await Promise.resolve()
  })
  expect(chat.result.current.transcript.contextClear.clearing).toBe(false)
  expect(chat.result.current.transcript.contextClear.conversationKey).not.toBe(before)
  expect(chat.result.current.transcript.transcriptItems.map((item) => item.itemId)).toEqual([
    'clear',
    'q'
  ])
})

it('keeps a question pending across a clear already present before leaving history', async () => {
  const { chat, root, align } = mount()
  await act(async () => {
    expect(await chat.result.current.transcript.historyWindow.open(1)).toBe(true)
  })
  const beforeKey = chat.result.current.transcript.contextClear.conversationKey
  const beforeRows = chat.result.current.transcript.transcriptItems
  const beforeMessages = chat.result.current.transcript.messages
  root.scrollTop = 37
  chat.rerender({ items: [old, clear, question] })
  expect(chat.result.current.transcript.historyWindow.shown).toBe(true)
  expect(chat.result.current.transcript.contextClear.conversationKey).toBe(beforeKey)
  expect(chat.result.current.transcript.transcriptItems).toBe(beforeRows)
  expect(chat.result.current.transcript.messages).toBe(beforeMessages)
  expect(root.scrollTop).toBe(37)
  expect(chat.result.current.transcript.transcriptItems.map((item) => item.itemId)).toEqual(['old'])
  const liveKey = chat.result.current.transcript.contextClear.conversationKey
  act(() => {
    startQuestion()
  })
  expect(chat.result.current.transcript.historyWindow.shown).toBe(false)
  expect(
    chat.result.current.transcript.messages.some((m) => m.botItemNote?.noteId === 'note')
  ).toBe(true)
  expect(useBotItemQuestionChatTarget.getState().target).not.toBeNull()
  await act(async () => {
    vi.advanceTimersByTime(151)
    await Promise.resolve()
  })
  expect(useBotItemQuestionChatTarget.getState().target).not.toBeNull()
  expect(chat.result.current.transcript.contextClear.conversationKey).toBe(liveKey)
  const index = chat.result.current.request.revealIndex
  expect(index).toBeGreaterThanOrEqual(0)
  const windowNode = root.querySelector('[data-native-chat-window]')
  if (!windowNode) {
    throw new Error('window missing')
  }
  const destination = document.createElement('div')
  destination.dataset.index = String(index)
  destination.innerHTML =
    '<span data-bot-needs-you-item="item" data-bot-needs-you-question="question"></span>'
  await act(async () => {
    windowNode.append(destination)
    await Promise.resolve()
  })
  expect(useBotItemQuestionChatTarget.getState().target).toBeNull()
  expect(align).toHaveBeenCalledOnce()
})

const nextClear: AgentJournalRenderItem = {
  itemId: 'clear-2',
  sequence: 4,
  revision: 1,
  observedAt: 4,
  body: {
    kind: 'status',
    text: 'clear',
    contextClear: { operationId: 'clear-2', afterFence: 3, clearedAt: 4 }
  }
}

it.each([false, true])(
  'invalidates a question for a genuine later clear while queued=%s',
  async (queued) => {
    const { chat } = mount()
    await act(async () => {
      expect(await chat.result.current.transcript.historyWindow.open(1)).toBe(true)
    })
    chat.rerender({ items: queued ? [old, clear, question] : [old, clear] })
    act(() => {
      startQuestion()
    })
    expect(useBotItemQuestionChatTarget.getState().target).not.toBeNull()
    if (queued) {
      expect(chat.result.current.request.railJump?.botQuestion).toBeDefined()
    }
    chat.rerender({ items: queued ? [old, clear, question, nextClear] : [old, clear, nextClear] })
    await act(async () => {
      vi.advanceTimersByTime(151)
      await Promise.resolve()
    })
    expect(useBotItemQuestionChatTarget.getState().target).toBeNull()
    expect(chat.result.current.transcript.historyWindow.shown).toBe(false)
  }
)

it('does not restore over a newer question or explicit navigation when old paging finishes', async () => {
  const { chat, never, reads } = mount()
  await act(async () => {
    expect(await chat.result.current.transcript.historyWindow.open(1)).toBe(true)
  })
  chat.rerender({ items: [old, clear] })
  let older = 0
  act(() => {
    older = startQuestion()
  })
  let newer = 0
  act(() => {
    newer = startQuestion()
  })
  expect(reads).toEqual([
    { requestId: older, source: 'old' },
    { requestId: newer, source: 'new' }
  ])
  await act(async () => {
    never.resolve('applied')
    await Promise.resolve()
  })
  expect(useBotItemQuestionChatTarget.getState().target?.requestId).toBe(newer)
  expect(chat.result.current.transcript.historyWindow.shown).toBe(false)
  act(() => {
    chat.result.current.navigation.beginNavigation()
  })
  expect(useBotItemQuestionChatTarget.getState().target).toBeNull()
  expect(chat.result.current.transcript.historyWindow.shown).toBe(false)
})

it('lands the newer question after a joined read updates the live projection', async () => {
  const { chat, never, root, align, reads } = mount(true)
  await act(async () => {
    expect(await chat.result.current.transcript.historyWindow.open(1)).toBe(true)
  })
  chat.rerender({ items: [old, clear] })
  let older = 0
  let newer = 0
  act(() => {
    older = startQuestion()
  })
  act(() => {
    newer = startQuestion()
  })
  expect(reads).toEqual([
    { requestId: older, source: 'old' },
    { requestId: newer, source: 'old' }
  ])
  chat.rerender({ items: [old, clear, question] })
  await act(async () => {
    never.resolve('applied')
    await Promise.resolve()
  })
  expect(useBotItemQuestionChatTarget.getState().target?.requestId).toBe(newer)
  const index = chat.result.current.request.revealIndex
  expect(index).toBeGreaterThanOrEqual(0)
  const container = root.querySelector('[data-native-chat-window]')
  if (!container) {
    throw new Error('window missing')
  }
  const destination = document.createElement('div')
  destination.dataset.index = String(index)
  destination.innerHTML =
    '<span data-bot-needs-you-item="item" data-bot-needs-you-question="question"></span>'
  await act(async () => {
    container.append(destination)
    await Promise.resolve()
  })
  expect(useBotItemQuestionChatTarget.getState().target).toBeNull()
  expect(align).toHaveBeenCalledOnce()
})

it('restores historical rows without replaying the already-seen clear', async () => {
  const { chat } = mount()
  await act(async () => {
    expect(await chat.result.current.transcript.historyWindow.open(1)).toBe(true)
  })
  chat.rerender({ items: [old, clear, question] })
  const key = chat.result.current.transcript.contextClear.conversationKey
  act(() => {
    startQuestion()
  })
  expect(chat.result.current.request.railJump?.botQuestion).toBeDefined()
  chat.rerender({ items: [old, clear] })
  expect(useBotItemQuestionChatTarget.getState().target).toBeNull()
  expect(chat.result.current.transcript.historyWindow.shown).toBe(true)
  expect(chat.result.current.transcript.transcriptItems.map((item) => item.itemId)).toEqual(['old'])
  await act(async () => {
    vi.advanceTimersByTime(151)
    await Promise.resolve()
  })
  expect(chat.result.current.transcript.contextClear.conversationKey).toBe(key)
  expect(chat.result.current.transcript.transcriptItems.map((item) => item.itemId)).toEqual(['old'])
})
