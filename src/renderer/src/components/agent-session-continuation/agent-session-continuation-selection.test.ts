import { describe, expect, it } from 'vitest'
import { chooseInitialContinuationAgent } from './agent-session-continuation-selection'

describe('chooseInitialContinuationAgent', () => {
  it('prefers another agent family over the current source agent when available', () => {
    expect(
      chooseInitialContinuationAgent({
        availableAgents: ['antigravity', 'claude', 'codex'],
        automaticAgents: ['antigravity', 'claude', 'codex'],
        sourceAgent: 'antigravity',
        defaultAgent: 'claude'
      })
    ).toBe('claude')

    expect(
      chooseInitialContinuationAgent({
        availableAgents: ['claude', 'codex'],
        automaticAgents: ['claude', 'codex'],
        sourceAgent: 'claude',
        defaultAgent: 'claude'
      })
    ).toBe('codex')
  })

  it('falls back to the source agent when no other agent family is available', () => {
    expect(
      chooseInitialContinuationAgent({
        availableAgents: ['claude'],
        automaticAgents: ['claude'],
        sourceAgent: 'claude',
        defaultAgent: 'claude'
      })
    ).toBe('claude')
  })

  it('keeps defaultAgent precedence when sourceAgent is null', () => {
    expect(
      chooseInitialContinuationAgent({
        availableAgents: ['claude', 'codex'],
        automaticAgents: ['codex', 'claude'],
        sourceAgent: null,
        defaultAgent: 'claude'
      })
    ).toBe('claude')
  })
})
