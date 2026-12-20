import { expect, it } from 'vitest'
import type { AgentSessionTurnCompletion } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import {
  chatUnreadCount,
  mergeUnsavedReplies,
  readReplies,
  readRoomReplies,
  receiveReplies
} from './bot-message-unread'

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

it('retires a rewound context only on a current read and ignores late reads and completions', () => {
  const old = receiveReplies(undefined, 'row', undefined, reply(7, 2))!
  const cursor = { epoch: 'second', sequence: 1 }
  expect(readReplies(old, cursor)).toBe(old)
  const reset = readReplies(old, cursor, true)
  expect(chatUnreadCount(reset)).toBe(0)
  const next = receiveReplies(reset, 'row', undefined, {
    ...reply(2, 3),
    journalCursor: { ...cursor, sequence: 2 }
  })!
  expect(readReplies(next, { epoch: 'first', sequence: 10 }, true)).toBe(next)
  expect(receiveReplies(next, 'row', undefined, reply(9, 2))).toBe(next)
  expect(chatUnreadCount(next)).toBe(3)
})

it('requires both the observed member cursor and the loaded room turn', () => {
  const first = receiveReplies(undefined, 'row', 'room', reply(7, 2))!
  const both = receiveReplies(first, 'row', 'room', reply(12, 3))!
  const cursor = { epoch: 'first', sequence: 7 }
  const reset = readRoomReplies(both, { epoch: 'new', sequence: 20 }, new Set())
  const unseen = receiveReplies(reset, 'row', 'room', {
    ...reply(15, 1),
    journalCursor: { epoch: 'new', sequence: 15 }
  })!
  expect(chatUnreadCount(unseen)).toBe(1)
  const shown = new Set(['turn-7', 'turn-12'])
  expect(chatUnreadCount(readRoomReplies(both, cursor, shown))).toBe(3)
  expect(
    chatUnreadCount(readRoomReplies(both, { ...cursor, sequence: 12 }, new Set(['turn-7'])))
  ).toBe(3)
  expect(chatUnreadCount(readRoomReplies(both, { ...cursor, sequence: 12 }, shown))).toBe(0)
})

it('reconciles an unsaved read and reply with later deliveries without replaying either', () => {
  const base = receiveReplies(undefined, 'row', undefined, reply(7, 2))!
  const local = receiveReplies(readReplies(base), 'row', undefined, reply(12, 3))!
  const stored = receiveReplies(base, 'row', undefined, reply(15, 1))!
  const merged = mergeUnsavedReplies(base, local, stored)
  expect(merged.through).toBe(7)
  expect(merged.last).toBe(15)
  expect(chatUnreadCount(merged)).toBe(4)
  expect(mergeUnsavedReplies(base, local, merged)).toEqual(merged)
  expect(chatUnreadCount(mergeUnsavedReplies(base, local, readReplies(stored)))).toBe(0)
})

it('preserves separate room reads and a shared completion across a failed write', () => {
  const first = receiveReplies(undefined, 'row', 'room', reply(7, 2))!
  const base = receiveReplies(first, 'row', 'room', reply(12, 3))!
  const cursor = { epoch: 'first', sequence: 12 }
  const side = (turn: string) =>
    receiveReplies(readRoomReplies(base, cursor, new Set([turn])), 'row', 'room', reply(15, 1))!
  const merged = mergeUnsavedReplies(base, side('turn-7'), side('turn-12'))
  expect(merged.pending).toEqual([{ sequence: 15, count: 1, turn: 'turn-15' }])
  const reset = readReplies(base, { epoch: 'next', sequence: 1 }, true)
  expect(mergeUnsavedReplies(base, merged, reset)).toBe(reset)
  expect(mergeUnsavedReplies(base, reset, merged)).toBe(reset)
})
