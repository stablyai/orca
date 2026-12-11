import { describe, expect, it } from 'vitest'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '../../../../../../shared/agent-session/requests/agent-session-current-requests-capability'
import { HistoryParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { SubscribeParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-subscribe-params'
import { phoneAgentSessionReadScope } from './structured-agent-session-current-requests'

const phone = {
  clientKind: 'mobile' as const,
  clientCapabilities: [AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY]
}
const cursor = { epoch: 'e', sequence: 9 }

// The phone's subagent drawer reads each child's rows from the chat's own feed (#62531).
describe('which agents a phone read gets', () => {
  it('keeps every agent for a phone chat that asks, through each params schema', () => {
    const subscribe = SubscribeParams.parse({
      sessionId: 'session-alpha',
      capabilities: { subagentRows: 1 }
    })
    const history = HistoryParams.parse({
      sessionId: 'session-alpha',
      direction: 'before',
      cursor,
      subagentRows: 1
    })
    expect(phoneAgentSessionReadScope(phone, subscribe.capabilities?.subagentRows)).toBeUndefined()
    expect(phoneAgentSessionReadScope(phone, history.subagentRows)).toBeUndefined()
  })

  it('trims a phone read that does not ask, and never a desktop read', () => {
    const subscribe = SubscribeParams.parse({ sessionId: 'session-alpha' })
    expect(phoneAgentSessionReadScope(phone, subscribe.capabilities?.subagentRows)).toBe(
      'own-agent'
    )
    expect(
      phoneAgentSessionReadScope({ clientKind: 'runtime', clientCapabilities: [] }, undefined)
    ).toBeUndefined()
  })
})
