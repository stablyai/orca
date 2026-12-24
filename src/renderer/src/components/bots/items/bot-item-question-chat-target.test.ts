import { expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  beginBotItemQuestionOpen,
  cancelBotItemQuestionOpen,
  claimBotItemQuestion,
  consumeBotItemQuestionInChat,
  isCurrentBotItemQuestionOpen,
  targetBotItemQuestion,
  useBotItemQuestionChatTarget,
  type BotItemQuestionChatTarget
} from './bot-item-question-chat-target'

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

it('retires only the question in the navigating transcript', () => {
  const requestId = beginBotItemQuestionOpen()
  const target: BotItemQuestionChatTarget = {
    requestId,
    hostId: LOCAL_EXECUTION_HOST_ID,
    sessionId: 'chat',
    workspaceId: 'folder:home',
    itemUid: 'item',
    questionId: 'question'
  }
  targetBotItemQuestion(target)
  claimBotItemQuestion(target)
  expect(useBotItemQuestionChatTarget.getState().claimed).toBe(true)
  consumeBotItemQuestionInChat(LOCAL_EXECUTION_HOST_ID, 'folder:other', 'chat')
  consumeBotItemQuestionInChat(LOCAL_EXECUTION_HOST_ID, 'folder:home', 'other')
  expect(useBotItemQuestionChatTarget.getState().target).toBe(target)
  consumeBotItemQuestionInChat(LOCAL_EXECUTION_HOST_ID, 'folder:home', 'chat')
  expect(useBotItemQuestionChatTarget.getState().target).toBeNull()
  expect(isCurrentBotItemQuestionOpen(requestId)).toBe(false)
})
