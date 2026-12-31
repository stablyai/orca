import { expect, it } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import {
  chainChildWaitsForParent,
  endedParentChainChildIds,
  skippedOpenHandoffIds
} from './bot-handoff-settle-rules'

const BOT = 'helper'
const SESSION_A = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1301')
const CHAT_A = `orca_session_id:${SESSION_A}`
const CHAT_B = 'orca_session_id:chat-b'

it('re-checks only read skipped handoffs addressed to the mailboxes of the chat whose turn ended', () => {
  const db = {
    getBotRequestOutcome: () => null,
    listSkippedOpenHandoffs: () => [
      { request: { message_id: 'read-a' }, message: { read: 1, to_handle: CHAT_A } },
      { request: { message_id: 'unread-a' }, message: { read: 0, to_handle: CHAT_A } },
      { request: { message_id: 'read-b' }, message: { read: 1, to_handle: CHAT_B } }
    ]
  }
  expect(skippedOpenHandoffIds(db, BOT, [CHAT_A])).toEqual(['read-a'])
})

it('keeps a chain child waiting while its parent is open, and releases it once the parent ends', () => {
  let parentOutcome: string | null = null
  const outcomes = { getBotRequestOutcome: () => parentOutcome }
  const child = { answersRequest: 'msg_parent' }
  expect(chainChildWaitsForParent(outcomes, child)).toBe(true)
  expect(chainChildWaitsForParent(outcomes, { answersRequest: 'msg_parent', group: null })).toBe(
    true
  )
  parentOutcome = 'answered'
  expect(chainChildWaitsForParent(outcomes, child)).toBe(false)
  expect(chainChildWaitsForParent(outcomes, {})).toBe(false)
  expect(chainChildWaitsForParent(outcomes, { answersRequest: 'msg_parent', group: {} })).toBe(
    false
  )
})

it('re-checks open chain children once their parent has an outcome', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const admit = (id: string, fromBotId: string, toBotId: string, answersRequest?: string) =>
      db.botRequests.admitBotRequest({
        rootKey: id,
        fromBotId,
        toBotId,
        purpose: 'handoff',
        depth: 1,
        record: JSON.stringify({
          fromBotId,
          fromBotName: fromBotId,
          toBotId,
          toBotName: toBotId,
          purpose: 'handoff',
          depth: 1,
          askers: [],
          request: null,
          conversation: null,
          ...(answersRequest ? { answersRequest } : {})
        }),
        message: { id, from: `run:${fromBotId}`, to: CHAT_B, subject: 'Subject', type: 'handoff' }
      })
    admit('msg_parent', 'asker', BOT)
    admit('msg_child', BOT, 'helper2', 'msg_parent')
    db.inbox.markAsReadAndDelivered(['msg_child'], { kind: 'session', sessionId: SESSION_A })
    expect(endedParentChainChildIds(db.botRequestOutcomes, BOT)).toEqual([])
    db.botRequestOutcomes.recordBotRequestOutcome('msg_parent', 'answered')
    expect(endedParentChainChildIds(db.botRequestOutcomes, BOT)).toEqual(['msg_child'])
    db.botRequestOutcomes.recordBotRequestOutcome('msg_child', 'unanswered')
    expect(endedParentChainChildIds(db.botRequestOutcomes, BOT)).toEqual([])
  } finally {
    db.close()
  }
})

it('re-checks only open handoffs marked skipped while a worker was running', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    for (const id of ['msg_skipped', 'msg_other']) {
      db.botRequests.admitBotRequest({
        rootKey: id,
        fromBotId: 'asker',
        toBotId: BOT,
        purpose: 'handoff',
        depth: 1,
        record: JSON.stringify({
          fromBotId: 'asker',
          fromBotName: 'Asker',
          toBotId: BOT,
          toBotName: 'Helper',
          purpose: 'handoff',
          depth: 1,
          askers: [],
          request: null,
          conversation: null
        }),
        message: {
          id,
          from: 'run:asker',
          to: CHAT_A,
          subject: 'Subject',
          type: 'handoff'
        }
      })
    }
    db.inbox.markAsReadAndDelivered(['msg_skipped'], { kind: 'session', sessionId: SESSION_A })
    db.botRequestOutcomes.markHandoffSkipped(['msg_skipped'], SESSION_A)
    expect(skippedOpenHandoffIds(db.botRequestOutcomes, BOT, [CHAT_A])).toEqual(['msg_skipped'])
    db.botRequestOutcomes.recordBotRequestOutcome('msg_skipped', 'answered')
    expect(skippedOpenHandoffIds(db.botRequestOutcomes, BOT, [CHAT_A])).toEqual([])
  } finally {
    db.close()
  }
})
