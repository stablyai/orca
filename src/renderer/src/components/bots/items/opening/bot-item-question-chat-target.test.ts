import { expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  beginBotItemQuestionOpen,
  cancelBotItemQuestionOpen,
  claimBotItemQuestion,
  completeBotItemQuestionFailure,
  consumeBotItemQuestionInChat,
  isCurrentBotItemQuestionOpen,
  retainQuestionResource,
  targetBotItemQuestion,
  useBotItemQuestionChatTarget,
  type BotItemQuestionChatTarget
} from './bot-item-question-chat-target'

it('keeps a suspended replacement scoped and invalidates it when admission expires', () => {
  vi.useFakeTimers()
  try {
    const first: BotItemQuestionChatTarget = {
      requestId: beginBotItemQuestionOpen(),
      hostId: LOCAL_EXECUTION_HOST_ID,
      sessionId: 'chat',
      workspaceId: 'folder:home',
      tabId: 'tab',
      itemUid: 'a',
      questionId: 'a'
    }
    targetBotItemQuestion(first)
    const disposed = vi.fn()
    retainQuestionResource(first, disposed, () => true)
    const second = beginBotItemQuestionOpen()
    consumeBotItemQuestionInChat(LOCAL_EXECUTION_HOST_ID, 'folder:home', 'chat', 'other-tab')
    expect(isCurrentBotItemQuestionOpen(second)).toBe(true)
    expect(disposed).not.toHaveBeenCalled()
    vi.advanceTimersByTime(30_000)
    expect(disposed).toHaveBeenCalledOnce()
    expect(isCurrentBotItemQuestionOpen(second)).toBe(false)
    targetBotItemQuestion({ ...first, requestId: second })
    expect(useBotItemQuestionChatTarget.getState().target).toBeNull()
  } finally {
    cancelBotItemQuestionOpen()
    vi.useRealTimers()
  }
})

it('does not give an older failure the identity of a synchronously started request', () => {
  const target: BotItemQuestionChatTarget = {
    requestId: beginBotItemQuestionOpen(),
    hostId: LOCAL_EXECUTION_HOST_ID,
    sessionId: 'chat',
    workspaceId: 'folder:home',
    itemUid: 'old',
    questionId: 'old'
  }
  targetBotItemQuestion(target)
  let newer = 0
  const stop = useBotItemQuestionChatTarget.subscribe((state, previous) => {
    if (previous.target === target && state.target === null) {
      newer = beginBotItemQuestionOpen()
      targetBotItemQuestion({ ...target, requestId: newer, itemUid: 'new' })
    }
  })
  const completed = completeBotItemQuestionFailure(target)
  stop()
  expect(completed).not.toBeNull()
  expect(completed).not.toBe(newer)
  expect(isCurrentBotItemQuestionOpen(newer)).toBe(true)
  expect(useBotItemQuestionChatTarget.getState().target?.itemUid).toBe('new')
  cancelBotItemQuestionOpen()
})

it('retires only the question in the navigating transcript', () => {
  const requestId = beginBotItemQuestionOpen()
  const target: BotItemQuestionChatTarget = {
    requestId,
    hostId: LOCAL_EXECUTION_HOST_ID,
    sessionId: 'chat',
    tabId: 'tab-1',
    workspaceId: 'folder:home',
    itemUid: 'item',
    questionId: 'question'
  }
  targetBotItemQuestion(target)
  claimBotItemQuestion(target)
  expect(useBotItemQuestionChatTarget.getState().claimed).toBe(true)
  consumeBotItemQuestionInChat(LOCAL_EXECUTION_HOST_ID, 'folder:other', 'chat', 'tab-1')
  consumeBotItemQuestionInChat(LOCAL_EXECUTION_HOST_ID, 'folder:home', 'other', 'tab-1')
  consumeBotItemQuestionInChat(LOCAL_EXECUTION_HOST_ID, 'folder:home', 'chat', 'tab-2')
  expect(useBotItemQuestionChatTarget.getState().target).toBe(target)
  consumeBotItemQuestionInChat(LOCAL_EXECUTION_HOST_ID, 'folder:home', 'chat', 'tab-1')
  expect(useBotItemQuestionChatTarget.getState().target).toBeNull()
  expect(isCurrentBotItemQuestionOpen(requestId)).toBe(false)
})
