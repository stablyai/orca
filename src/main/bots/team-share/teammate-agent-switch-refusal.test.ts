import { describe, expect, it } from 'vitest'
import type { RpcContext } from '../../runtime/rpc/core'
import type { BotShareCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import { teammateAgentRefusal } from './teammate-call-admission'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the send rule reads neither.
const context = {} as RpcContext
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the send rule reads neither.
const scope = { botId: 'bot-1' } as BotShareCallerScope
const envelope = { sessionId: 's1', clientOperationId: 'op1', expectedRuntimeFence: 1 }

describe('a teammate message naming another agent', () => {
  it('is refused, while the same message without a target is admitted', () => {
    const body = { type: 'message', blocks: [{ type: 'text', text: 'hi' }] }
    expect(
      teammateAgentRefusal(context, scope, 'agentSession.send', {
        envelope,
        body,
        targetSelection: { agent: 'codex' }
      })
    ).toBe('method_not_found')
    expect(teammateAgentRefusal(context, scope, 'agentSession.send', { envelope, body })).toBeNull()
  })
})
