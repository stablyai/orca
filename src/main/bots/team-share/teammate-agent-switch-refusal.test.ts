import { afterEach, describe, expect, it } from 'vitest'
import type { RpcContext } from '../../runtime/rpc/core'
import type { BotShareCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { teammateAgentRefusal, withoutTeammateSwitchTarget } from './teammate-call-admission'

/** A partial fake: only the fields the code under test reads. */
function fake<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fake carries only the fields the code under test reads.
  return value as T
}

const context = fake<RpcContext>({})
const scope = fake<BotShareCallerScope>({ botId: 'bot-1' })
const envelope = { sessionId: 's1', clientOperationId: 'op1', expectedRuntimeFence: 1 }
const body = { type: 'message', blocks: [{ type: 'text', text: 'hi' }] }
const send = (targetSelection?: { agent: string }) =>
  teammateAgentRefusal(context, scope, 'agentSession.send', {
    envelope,
    body,
    ...(targetSelection ? { targetSelection } : {})
  })

afterEach(() => setStructuredAgentSessionHost(null))

describe('a teammate message and the chat agent', () => {
  it('admits a message naming the running agent and refuses one naming another', () => {
    setStructuredAgentSessionHost(
      fake<StructuredAgentSessionHost>({
        sessionAgent: (sessionId: string) => (sessionId === 's1' ? 'claude' : undefined)
      })
    )
    expect(send()).toBeNull()
    expect(send({ agent: 'claude' })).toBeNull()
    expect(send({ agent: 'codex' })).toBe('method_not_found')
    // Admitted, it still must not switch back a chat the owner's queued switch moves.
    const admitted = { envelope, body, targetSelection: { agent: 'claude' } }
    expect(withoutTeammateSwitchTarget('agentSession.send', admitted)).toEqual({ envelope, body })
  })
})
