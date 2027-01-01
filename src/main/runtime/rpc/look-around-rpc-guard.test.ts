import { describe, expect, it } from 'vitest'
import { assertLookAroundMayCall } from './look-around-rpc-guard'

const CHAT = '11111111-1111-4111-8111-111111111111'
const LOOK = '22222222-2222-4222-8222-222222222222'
const TIDY = '33333333-3333-4333-8333-333333333333'

const runtime = {
  parts: {
    bots: {
      lookAround: {
        botOfLook: (id: string) => (id === LOOK ? 'bot-1' : null),
        botOfTidyUp: (id: string) => (id === TIDY ? 'bot-1' : null)
      }
    }
  }
}

function call(method: string, agentSessionId: string | undefined, params: unknown): void {
  assertLookAroundMayCall(
    runtime,
    { method, orchestrationCompatibilityEvidence: { agentSessionId } },
    undefined,
    params
  )
}

const LOOK_REFUSED = 'Looking around can only read. Suggest this as a next step instead.'

describe('assertLookAroundMayCall', () => {
  it('refuses a post from a look-around run, whichever chat its params name', () => {
    expect(() => call('connector.postOwner', LOOK, { callerSessionId: CHAT })).toThrow(LOOK_REFUSED)
    expect(() => call('connector.postOwner', undefined, { callerSessionId: LOOK })).toThrow(
      LOOK_REFUSED
    )
    expect(() => call('connector.reply', LOOK, { sessionId: CHAT })).toThrow(LOOK_REFUSED)
    expect(() => call('orchestration.send', LOOK, {})).toThrow(LOOK_REFUSED)
    expect(() => call('automation.runNow', LOOK, {})).toThrow(LOOK_REFUSED)
  })

  it('refuses a tidy-up run every call', () => {
    expect(() => call('connector.postOwner', TIDY, { callerSessionId: CHAT })).toThrow(
      'A tidy-up only replies: everything it needs is in its prompt.'
    )
  })

  it('lets a chat post, and a look-around run read', () => {
    expect(() => call('connector.postOwner', CHAT, { callerSessionId: CHAT })).not.toThrow()
    expect(() => call('connector.reply', CHAT, { sessionId: CHAT })).not.toThrow()
    expect(() => call('orchestration.taskList', LOOK, {})).not.toThrow()
    expect(() => call('automation.list', LOOK, {})).not.toThrow()
    // Its handler allows only the verbs that read.
    expect(() => call('connector.act', LOOK, { sessionId: LOOK, verb: 'read' })).not.toThrow()
  })
})
