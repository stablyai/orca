import { expect, it } from 'vitest'
import { chooseInitialContinuationAgent } from './agent-session-continuation-selection'

it('preselects the configured default, then the source agent, then the first detected one', () => {
  const choose = (args: Partial<Parameters<typeof chooseInitialContinuationAgent>[0]>) =>
    chooseInitialContinuationAgent({
      availableAgents: ['claude', 'codex', 'antigravity'],
      automaticAgents: ['codex', 'antigravity'],
      sourceAgent: 'claude',
      defaultAgent: 'antigravity',
      ...args
    })

  expect(choose({})).toBe('antigravity')
  expect(choose({ defaultAgent: 'blank' })).toBe('claude')
  expect(choose({ availableAgents: ['claude', 'codex'] })).toBe('claude')
  expect(choose({ defaultAgent: null, sourceAgent: null })).toBe('codex')
})
