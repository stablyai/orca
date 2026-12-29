import { describe, expect, it } from 'vitest'
import type { RpcContext } from '../../../core'
import type { RpcCallerIdentity } from '../../../callers/rpc-caller-identity'
import type { RpcCallerScope } from '../../../callers/rpc-caller-scope'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { BOT_REQUEST_OUTCOME_METHOD } from './request-outcome'

// A handoff the receiving bot has answered, as the host's orchestration record holds it.
const dbFor = (fromBotId: string | null) => ({
  botRequests: { getBotRequest: () => ({ from_bot_id: fromBotId }) },
  inbox: {
    getMessageById: () => ({
      id: 'msg_1',
      thread_id: null,
      from_handle: 'orca://session/sender',
      to_handle: 'orca://session/receiver'
    }),
    getThreadMessagesFor: () => [
      {
        id: 'msg_2',
        body: 'Done.',
        payload: JSON.stringify({ botAnswer: true, requestId: 'msg_1' })
      }
    ]
  },
  botRequestOutcomes: { getBotRequestOutcome: () => 'answered' }
})

function contextFor(db: object, caller: RpcCallerIdentity, callerScope?: RpcCallerScope) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these context fields.
  return {
    runtime: {
      parts: { orchestration: { getOrchestrationDb: () => db } }
    },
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
  it('refuses an agent over a paired device', () => {
    const agent = { kind: 'paired-device', deviceId: 'desktop_b', agent: true } as const
    expect(() => readAs(agent)).toThrow('Bot requests are read in Orca.')
    expect(() =>
      BOT_REQUEST_OUTCOME_METHOD.handler(
        { messageId: 'msg_1', onClient: true },
        contextFor(dbFor(null), agent)
      )
    ).toThrow('Bot requests are read in Orca.')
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
      db.botRequests.reserveBotRequest({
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
      db.botRequests.admitBotRequest({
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
