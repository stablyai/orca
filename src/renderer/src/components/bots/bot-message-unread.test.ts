import { expect, it } from 'vitest'
import type { AgentSessionTurnCompletion } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import { chatUnreadCount, readReplies, receiveReplies } from './bot-message-unread'

function reply(sequence: number, botReplyCount: number): AgentSessionTurnCompletion {
  return {
    sessionId: 'chat',
    turnId: `turn-${sequence}`,
    outcome: 'success',
    journalCursor: { epoch: 'first', sequence },
    completedAt: sequence,
    botReplyCount,
    scope: {
      executionHostId: 'local',
      workspaceId: 'folder:one',
      workspaceKind: 'folder',
      wslDistro: null
    }
  }
}

it('keeps a newer reply across a delayed read, reload and repeated completion', () => {
  const first = receiveReplies(undefined, 'local/bot', undefined, reply(7, 2))!
  const next = receiveReplies(first, 'local/bot', undefined, reply(12, 1))!
  expect(chatUnreadCount(next)).toBe(3)
  const saved = JSON.parse(JSON.stringify(next))
  const read = readReplies(saved, { epoch: 'first', sequence: 7 })
  expect(chatUnreadCount(read)).toBe(1)
  expect(receiveReplies(read, 'local/bot', undefined, reply(7, 2))).toBe(read)
  expect(receiveReplies(read, 'local/bot', undefined, reply(12, 1))).toBe(read)
  expect(readReplies(read, { epoch: 'old', sequence: 50 })).toBe(read)
  expect(chatUnreadCount(readReplies(read))).toBe(0)
})

it('does not resurrect a reply when the view arrived before completion', () => {
  const seen = receiveReplies(undefined, 'local/bot', undefined, reply(7, 2), {
    epoch: 'first',
    sequence: 8
  })!
  expect(chatUnreadCount(seen)).toBe(0)
  expect(receiveReplies(seen, 'local/bot', undefined, { ...reply(9, 1), quiet: true })).toBe(seen)
  expect(receiveReplies(seen, 'local/bot', undefined, reply(10, 0))).toBe(seen)
  const reset = receiveReplies(seen, 'local/bot', undefined, {
    ...reply(1, 1),
    journalCursor: { epoch: 'new', sequence: 1 }
  })!
  expect(chatUnreadCount(reset)).toBe(1)
})
