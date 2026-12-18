import { describe, expect, it } from 'vitest'
import type { RpcContext } from '../core'
import type { RpcCallerIdentity } from '../callers/rpc-caller-identity'
import type { RpcCallerScope } from '../callers/rpc-caller-scope'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { botAnswerPayload } from './orchestration/messaging/bot-request-answer'
import { BOT_REQUEST_OUTCOME_METHOD } from './bots-request-outcome'

// A handoff the receiving bot has answered, as the host's orchestration record holds it.
const dbFor = (fromBotId: string | null) => ({
  getBotRequest: () => ({ from_bot_id: fromBotId }),
  getMessageById: () => ({
    id: 'msg_1',
    thread_id: null,
    from_handle: 'orca://session/sender',
    to_handle: 'orca://session/receiver'
  }),
  getThreadMessagesFor: () => [
    { id: 'msg_2', body: 'Done.', payload: JSON.stringify({ botAnswer: true, requestId: 'msg_1' }) }
  ],
  getBotRequestOutcome: () => 'answered'
})

function contextFor(db: object, caller: RpcCallerIdentity, callerScope?: RpcCallerScope) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these context fields.
  return {
    runtime: { getOrchestrationDb: () => db },
    caller,
    callerScope,
    pairedDeviceId: caller.kind === 'paired-device' ? caller.deviceId : undefined
  } as unknown as RpcContext
}

function readAs(
  caller: RpcCallerIdentity,
  callerScope?: RpcCallerScope,
  fromBotId: string | null = 'bot-asks'
) {
  return BOT_REQUEST_OUTCOME_METHOD.handler(
    { messageId: 'msg_1' },
    contextFor(dbFor(fromBotId), caller, callerScope)
  )
}

describe('bots.request.outcome', () => {
  it('attributes only the latest direct reply to the receiving chat when requests share a thread', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const ctx = contextFor(db, { kind: 'desktop' })
      const from = 'orca_session_id:11111111-1111-4111-8111-111111111111'
      const to = 'orca_session_id:22222222-2222-4222-8222-222222222222'
      const ask = (id: string, worker = false) => {
        const request = { fromBotId: 'a', toBotId: 'b', purpose: 'handoff', depth: 1 } as const
        db.admitBotRequest({
          ...request,
          rootKey: id,
          record: JSON.stringify({
            ...request,
            fromWorker: worker,
            askers: [{ kind: 'owner' }],
            conversation: null
          }),
          message: { id, from, to, threadId: 'shared', subject: 'Review', body: id }
        })
      }
      const reply = (id: string, body: string, sender = to) =>
        db.insertMessage({
          from: sender,
          to: from,
          subject: 'Review',
          body,
          threadId: 'shared',
          replyTo: id,
          payload: botAnswerPayload(db, db.getMessageById(id)!)
        })
      const read = (messageId: string) => BOT_REQUEST_OUTCOME_METHOD.handler({ messageId }, ctx)
      ask('first')
      ask('second')
      expect(read('first').answer).toBeNull()
      reply('first', 'Accepted')
      reply('second', 'Index done')
      reply('first', 'Draft done')
      expect(read('second')).toMatchObject({ answer: 'Index done', homeReplyBotId: 'b' })
      expect(read('first')).toMatchObject({
        answer: 'Draft done',
        homeReplyBotId: 'b',
        chatId: '22222222-2222-4222-8222-222222222222'
      })
      reply(
        'first',
        'From a different chat',
        'orca_session_id:33333333-3333-4333-8333-333333333333'
      )
      expect(read('first').homeReplyBotId).toBeUndefined()
      ask('worker', true)
      reply('worker', 'For the worker')
      expect(read('worker').homeReplyBotId).toBeUndefined()
    } finally {
      db.close()
    }
  })

  it("reads the answered request in a person's Orca, a paired desktop's or phone's, and the host CLI", () => {
    const desktop = readAs(
      { kind: 'paired-device', deviceId: 'desktop_b' },
      {
        kind: 'runtime-paired',
        grants: []
      }
    )
    expect(desktop).toMatchObject({ outcome: 'answered', answer: 'Done.', mailIds: ['msg_2'] })
    expect(readAs({ kind: 'paired-device', deviceId: 'phone' }, { kind: 'mobile' })).toEqual(
      desktop
    )
    expect(readAs({ kind: 'desktop' })).toEqual(desktop)
    expect(readAs({ kind: 'local-cli' })).toEqual(desktop)
  })

  it("leaves a project chat's reply mail as its own rows", () => {
    expect(readAs({ kind: 'desktop' }, undefined, null)).toMatchObject({
      answer: 'Done.',
      mailIds: []
    })
  })

  it('refuses an agent over a paired device', () => {
    expect(() => readAs({ kind: 'paired-device', deviceId: 'desktop_b', agent: true })).toThrow()
  })

  it('reads a recorded outcome after the request mail is gone', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      db.admitBotRequest({
        rootKey: 'msg_1',
        fromBotId: 'bot-asks',
        toBotId: 'bot-answers',
        purpose: 'handoff',
        depth: 1,
        record: '{}',
        message: { id: 'msg_1', from: 'orca://session/sender', to: 'bot', subject: 's', body: 'b' }
      })
      db.recordBotRequestOutcome('msg_1', 'answered')
      db.resetMessages()
      expect(
        BOT_REQUEST_OUTCOME_METHOD.handler(
          { messageId: 'msg_1' },
          contextFor(db, { kind: 'desktop' })
        )
      ).toEqual({
        outcome: 'answered',
        answer: null,
        mailIds: [],
        chatId: null
      })
    } finally {
      db.close()
    }
  })

  it('marks delivered only once the request is admitted with its mail stored, not while pending or reserved', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const ctx = contextFor(db, { kind: 'desktop' })
      // Not yet admitted (e.g. still held in paired_server_asks card/admit or after delivery error).
      expect(
        BOT_REQUEST_OUTCOME_METHOD.handler({ messageId: 'msg_pending' }, ctx).delivered
      ).not.toBe(true)

      // Reserved for --chat new before the mail is stored: still not delivered.
      db.reserveBotRequest({
        messageId: 'msg_reserved',
        rootKey: 'msg_reserved',
        fromBotId: null,
        toBotId: 'bot-answers',
        purpose: 'question',
        depth: 1,
        record: '{}'
      })
      expect(
        BOT_REQUEST_OUTCOME_METHOD.handler({ messageId: 'msg_reserved' }, ctx).delivered
      ).not.toBe(true)

      // Committed into bot_requests + messages: confirmed delivered.
      db.admitBotRequest({
        rootKey: 'msg_delivered',
        fromBotId: null,
        toBotId: 'bot-answers',
        purpose: 'question',
        depth: 1,
        record: '{}',
        message: {
          id: 'msg_delivered',
          from: 'builder on dev-linux',
          to: 'orca_session_id:chat-design',
          subject: 'Empty state',
          body: 'Thoughts?'
        }
      })
      expect(BOT_REQUEST_OUTCOME_METHOD.handler({ messageId: 'msg_delivered' }, ctx)).toMatchObject(
        {
          outcome: null,
          delivered: true
        }
      )
    } finally {
      db.close()
    }
  })
})
