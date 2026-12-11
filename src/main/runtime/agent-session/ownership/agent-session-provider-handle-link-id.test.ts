import { describe, expect, it } from 'vitest'
import { isAgentSessionProviderHandleLinkId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionProviderHandleLinkId } from './agent-session-provider-handle-link-id'

describe('agentSessionProviderHandleLinkId', () => {
  it('keeps already-valid link ids verbatim', () => {
    expect(agentSessionProviderHandleLinkId('antigravity', 1, 'session-abc_1')).toBe(
      'antigravity-1-session-abc_1'
    )
  })

  it.each(['acp:coder-acp:0193c8a1-2b4d', 'projects/demo/sessions/v1.0', '/home/u/.pi/s.jsonl'])(
    'turns opaque native id %s into a valid link id',
    (nativeId) => {
      expect(
        isAgentSessionProviderHandleLinkId(agentSessionProviderHandleLinkId('a', 1, nativeId))
      ).toBe(true)
    }
  )

  it('keeps distinct native ids distinct when they share a slug', () => {
    const ids = ['acp:foo:bar', 'acp_foo_bar', 'acp/foo/bar'].map((id) =>
      agentSessionProviderHandleLinkId('a', 1, id)
    )
    expect(new Set(ids).size).toBe(3)
  })

  it('keeps distinct long native ids distinct and bounded', () => {
    const prefix = 'a'.repeat(140)
    const first = agentSessionProviderHandleLinkId('a', 1, `${prefix}-1`)
    const second = agentSessionProviderHandleLinkId('a', 1, `${prefix}-2`)
    expect(isAgentSessionProviderHandleLinkId(first)).toBe(true)
    expect(isAgentSessionProviderHandleLinkId(second)).toBe(true)
    expect(first).not.toBe(second)
  })
})
