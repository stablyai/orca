import { expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  beginBotItemQuestionOpen,
  cancelBotItemQuestionOpen,
  claimBotItemQuestion,
  completeBotItemQuestionFailure,
  consumeBotItemQuestionInChat,
  isCurrentBotItemQuestionOpen,
  onQuestionOwnershipLoss,
  questionOwnershipUnavailable,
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

it('does not restore a superseded question after a newer navigation', () => {
  const older = beginBotItemQuestionOpen()
  const newer = beginBotItemQuestionOpen()
  targetBotItemQuestion({
    requestId: older,
    hostId: LOCAL_EXECUTION_HOST_ID,
    sessionId: 'old-chat',
    workspaceId: 'folder:home',
    itemUid: 'old-item',
    questionId: 'old-event'
  })
  expect(useBotItemQuestionChatTarget.getState().target).toBeNull()
  expect(isCurrentBotItemQuestionOpen(older)).toBe(false)
  expect(isCurrentBotItemQuestionOpen(newer)).toBe(true)
  cancelBotItemQuestionOpen()
  expect(isCurrentBotItemQuestionOpen(newer)).toBe(false)
})

it('reports an ownership move once and leaves a newer request untouched', () => {
  const notice = vi.spyOn(toast, 'info').mockImplementation(() => '')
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
  const release = vi.fn()
  const stop = onQuestionOwnershipLoss(target, release)
  setWindowOwnershipSnapshot({
    claims: [],
    ownerByWorkspace: {
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'folder:home')]: 'other-window'
    }
  })
  expect(release).toHaveBeenCalledOnce()
  expect(useBotItemQuestionChatTarget.getState().target).toBeNull()
  expect(notice).toHaveBeenCalledOnce()
  const newer = beginBotItemQuestionOpen()
  questionOwnershipUnavailable(requestId)
  expect(isCurrentBotItemQuestionOpen(newer)).toBe(true)
  expect(notice).toHaveBeenCalledOnce()
  stop()
  cancelBotItemQuestionOpen()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  notice.mockRestore()
})

it('does not cancel or report an older ownership loss after a replacement starts', () => {
  const notice = vi.spyOn(toast, 'info').mockImplementation(() => '')
  const old: BotItemQuestionChatTarget = {
    requestId: beginBotItemQuestionOpen(),
    hostId: LOCAL_EXECUTION_HOST_ID,
    sessionId: 'chat',
    workspaceId: 'folder:home',
    itemUid: 'old',
    questionId: 'old'
  }
  targetBotItemQuestion(old)
  let newer = 0
  const stop = onQuestionOwnershipLoss(old, () => {
    newer = beginBotItemQuestionOpen()
    targetBotItemQuestion({ ...old, requestId: newer, itemUid: 'new' })
  })
  questionOwnershipUnavailable(old.requestId)
  expect(useBotItemQuestionChatTarget.getState().target?.requestId).toBe(newer)
  expect(notice).not.toHaveBeenCalled()
  stop()
  cancelBotItemQuestionOpen()
  notice.mockRestore()
})

it('reports a current ownership loss before a target is published only once', () => {
  const notice = vi.spyOn(toast, 'info').mockImplementation(() => '')
  const requestId = beginBotItemQuestionOpen()
  questionOwnershipUnavailable(requestId)
  questionOwnershipUnavailable(requestId)
  expect(isCurrentBotItemQuestionOpen(requestId)).toBe(false)
  expect(notice).toHaveBeenCalledOnce()
  notice.mockRestore()
})

it('clears a replaced question timer without affecting the newer target', () => {
  vi.useFakeTimers()
  const notice = vi.spyOn(toast, 'info').mockImplementation(() => '')
  try {
    const first = beginBotItemQuestionOpen()
    targetBotItemQuestion({
      requestId: first,
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceId: 'folder:home',
      sessionId: 'chat',
      itemUid: 'one',
      questionId: 'one'
    })
    const second = beginBotItemQuestionOpen()
    targetBotItemQuestion({
      requestId: second,
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceId: 'folder:home',
      sessionId: 'chat',
      itemUid: 'two',
      questionId: 'two'
    })
    expect(vi.getTimerCount()).toBe(1)
    expect(useBotItemQuestionChatTarget.getState().target?.requestId).toBe(second)
    cancelBotItemQuestionOpen()
    expect(vi.getTimerCount()).toBe(0)
    expect(notice).not.toHaveBeenCalled()
  } finally {
    notice.mockRestore()
    vi.useRealTimers()
  }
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
