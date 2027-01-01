import { describe, expect, it } from 'vitest'
import { listedAgentCopies } from './agent-copy-listing'

describe('listedAgentCopies', () => {
  it('lists enabled copies by id, name and base agent, and leaves turned-off ones out', () => {
    const copies = [
      { id: 'claude.code-mode', name: 'Code Mode', agent: 'claude', args: '--verbose' },
      { id: 'claude.off', name: 'Off', agent: 'claude', disabled: true }
    ]

    expect(listedAgentCopies(copies)).toEqual([
      { id: 'claude.code-mode', name: 'Code Mode', agent: 'claude' }
    ])
  })
})
