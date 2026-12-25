import { describe, expect, it } from 'vitest'
import { isAgentSessionProviderHandleLinkId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionProviderHandleLinkId } from './agent-session-provider-handle-link-id'

describe('agentSessionProviderHandleLinkId', () => {
  it('keeps distinct long native ids distinct and bounded', () => {
    const prefix = 'a'.repeat(140)
    const first = agentSessionProviderHandleLinkId('a', 1, `${prefix}-1`)
    const second = agentSessionProviderHandleLinkId('a', 1, `${prefix}-2`)
    expect(isAgentSessionProviderHandleLinkId(first)).toBe(true)
    expect(isAgentSessionProviderHandleLinkId(second)).toBe(true)
    expect(first).not.toBe(second)
  })
})
