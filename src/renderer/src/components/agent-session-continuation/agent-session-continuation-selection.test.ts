import { describe, expect, it } from 'vitest'
import { chooseInitialContinuationAgent } from './agent-session-continuation-selection'

describe('chooseInitialContinuationAgent', () => {
  it('prefers the configured defaultAgent over an available sourceAgent', () => {
    expect(
      chooseInitialContinuationAgent({
        availableAgents: ['claude', 'antigravity'],
        automaticAgents: ['claude', 'antigravity'],
        sourceAgent: 'claude',
        defaultAgent: 'antigravity'
      })
    ).toBe('antigravity')
  })

  it('falls back to sourceAgent when defaultAgent is unset, blank, or unavailable', () => {
    expect(
      chooseInitialContinuationAgent({
        availableAgents: ['claude', 'codex'],
        automaticAgents: ['codex'],
        sourceAgent: 'claude',
        defaultAgent: null
      })
    ).toBe('claude')

    expect(
      chooseInitialContinuationAgent({
        availableAgents: ['claude', 'codex'],
        automaticAgents: ['codex'],
        sourceAgent: 'claude',
        defaultAgent: 'blank'
      })
    ).toBe('claude')

    expect(
      chooseInitialContinuationAgent({
        availableAgents: ['claude', 'codex'],
        automaticAgents: ['codex'],
        sourceAgent: 'claude',
        defaultAgent: 'antigravity'
      })
    ).toBe('claude')
  })

  it('falls back to the first automatic agent or null when neither default nor source is available', () => {
    expect(
      chooseInitialContinuationAgent({
        availableAgents: ['codex', 'antigravity'],
        automaticAgents: ['antigravity'],
        sourceAgent: null,
        defaultAgent: 'claude'
      })
    ).toBe('antigravity')

    expect(
      chooseInitialContinuationAgent({
        availableAgents: ['codex'],
        automaticAgents: [],
        sourceAgent: null,
        defaultAgent: null
      })
    ).toBeNull()
  })
})
