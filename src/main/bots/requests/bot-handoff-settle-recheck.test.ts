import { expect, it } from 'vitest'
import {
  chainChildWaitsForParent,
  handoffCanSettle,
  skippedOpenHandoffIds
} from '../../runtime/rpc/methods/orchestration/messaging/bot-handoff-settle-rules'

const BOT = 'helper'
const PARENT = 'msg_parent'
const CHAT_A = 'orca_session_id:chat-a'
const CHAT_B = 'orca_session_id:chat-b'

it('re-checks only read handoffs addressed to the chat whose turn ended', () => {
  const db = {
    getBotRequestOutcome: () => null,
    listOpenBotHandoffs: () => [
      { request: { message_id: 'read-a' }, message: { read: 1, to_handle: CHAT_A } },
      { request: { message_id: 'unread-a' }, message: { read: 0, to_handle: CHAT_A } },
      { request: { message_id: 'read-b' }, message: { read: 1, to_handle: CHAT_B } }
    ]
  }
  // The ended turn carried no requests; its chat's skipped read handoff is still looked up again.
  expect(skippedOpenHandoffIds(db, BOT, [CHAT_A])).toEqual(['read-a'])
})

it('keeps a chain child waiting while its parent is open, and releases it once the parent ends', () => {
  let parentOutcome: string | null = null
  const outcomes = { getBotRequestOutcome: () => parentOutcome }
  const child = { answersRequest: PARENT }
  expect(chainChildWaitsForParent(outcomes, child)).toBe(true)
  parentOutcome = 'posted'
  expect(chainChildWaitsForParent(outcomes, child)).toBe(false)
  expect(chainChildWaitsForParent(outcomes, {})).toBe(false)
})

it('settles only after the recipient turn, workers, children, and follow-up mail are clear', () => {
  const clear = {
    read: true,
    recipientTurnOpen: false,
    hasActiveWorker: false,
    hasOpenChild: false,
    hasDeliverableFollowUp: false
  }
  expect(handoffCanSettle(clear)).toBe(true)
  expect(handoffCanSettle({ ...clear, read: false })).toBe(false)
  expect(handoffCanSettle({ ...clear, recipientTurnOpen: true })).toBe(false)
  expect(handoffCanSettle({ ...clear, hasActiveWorker: true })).toBe(false)
  expect(handoffCanSettle({ ...clear, hasOpenChild: true })).toBe(false)
  expect(handoffCanSettle({ ...clear, hasDeliverableFollowUp: true })).toBe(false)
})
