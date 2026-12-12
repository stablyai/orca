import { describe, expect, it } from 'vitest'
import type { BotShareCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import { teammateSendParams } from './teammate-call-admission'

/** A partial fake: only the fields the code under test reads. */
function fake<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fake carries only the fields the code under test reads.
  return value as T
}

const envelope = { sessionId: 's1', clientOperationId: 'op1', expectedRuntimeFence: 1 }
const body = { type: 'message', blocks: [{ type: 'text', text: 'hi' }] }
const params = { envelope, body, optionsAgent: 'claude', targetSelection: { agent: 'codex' } }

describe('a teammate message and the chat agent', () => {
  it("drops a teammate's agent target and keeps the owner's", () => {
    const teammate = fake<BotShareCallerScope>({ botId: 'bot-1' })
    expect(teammateSendParams(teammate, 'agentSession.send', params)).toEqual({
      envelope,
      body,
      optionsAgent: 'claude'
    })
    const owner = fake<BotShareCallerScope>({
      kind: 'bot-share',
      botId: 'bot-1',
      viewedBy: 'owner'
    })
    expect(teammateSendParams(owner, 'agentSession.send', params)).toBe(params)
  })
})
