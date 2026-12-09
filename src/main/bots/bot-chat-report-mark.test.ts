import { beforeEach, describe, expect, it } from 'vitest'
import {
  markBotChatReported,
  takeBotChatReported,
  resetBotChatReportMarks
} from './bot-chat-report-mark'

describe('bot chat report marks', () => {
  beforeEach(() => resetBotChatReportMarks())

  it('hands a mark out once, for the chat that reported', () => {
    markBotChatReported('chat-a')
    expect(takeBotChatReported('chat-b')).toBe(false)
    expect(takeBotChatReported('chat-a')).toBe(true)
    expect(takeBotChatReported('chat-a')).toBe(false)
  })
})
