import { expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  beginBotItemQuestionOpen,
  cancelBotItemQuestionOpen,
  isCurrentBotItemQuestionOpen,
  targetBotItemQuestion,
  useBotItemQuestionChatTarget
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
