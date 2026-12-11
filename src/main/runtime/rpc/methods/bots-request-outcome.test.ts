import { describe, expect, it } from 'vitest'
import type { RpcContext } from '../core'
import type { RpcCallerIdentity } from '../callers/rpc-caller-identity'
import type { RpcCallerScope } from '../callers/rpc-caller-scope'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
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

function readAs(
  caller: RpcCallerIdentity,
  callerScope?: RpcCallerScope,
  fromBotId: string | null = 'bot-asks'
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these context fields.
  const context = {
    runtime: { getOrchestrationDb: () => dbFor(fromBotId) },
    caller,
    callerScope,
    pairedDeviceId: caller.kind === 'paired-device' ? caller.deviceId : undefined
  } as unknown as RpcContext
  return BOT_REQUEST_OUTCOME_METHOD.handler({ messageId: 'msg_1' }, context)
}

describe('bots.request.outcome', () => {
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

  it('keeps the recorded outcome after the request mail is reset', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      db.reserveBotRequest({
        messageId: 'msg_1',
        rootKey: 'root',
        fromBotId: null,
        toBotId: 'docs',
        purpose: 'handoff',
        depth: 1,
        record: '{}'
      })
      db.admitReservedBotRequest({
        id: 'msg_1',
        from: 'orca_session_id:sender',
        to: 'orca_session_id:receiver',
        subject: 'Update the install docs',
        type: 'handoff'
      })
      db.recordBotAnswer('msg_1')
      db.resetMessages()

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these context fields.
      const context = {
        runtime: { getOrchestrationDb: () => db },
        caller: { kind: 'desktop' }
      } as unknown as RpcContext
      expect(BOT_REQUEST_OUTCOME_METHOD.handler({ messageId: 'msg_1' }, context)).toEqual({
        outcome: 'answered',
        answer: null,
        mailIds: [],
        chatId: null
      })
    } finally {
      db.close()
    }
  })
})
