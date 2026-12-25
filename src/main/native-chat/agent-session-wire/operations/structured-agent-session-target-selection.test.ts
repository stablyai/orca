import { describe, expect, it } from 'vitest'
import { structuredAgentSessionCompactBody } from './structured-agent-session-command-turn'
import { resolveAdmittedTargetSelection } from './structured-agent-session-target-selection'

const STAGED = { agent: 'antigravity', options: { model: 'gemini-4-neon-medium' } } as const

describe('resolveAdmittedTargetSelection', () => {
  it('does not inherit stagedTargetSelection for conversation commands or connector claims', () => {
    const compact = resolveAdmittedTargetSelection(
      { body: structuredAgentSessionCompactBody('focus on tests') },
      { stagedTargetSelection: STAGED }
    )
    expect(compact).toEqual({ targetSelection: undefined, inheritedFromStaged: false })

    const claim = resolveAdmittedTargetSelection(
      { body: { connectorClaim: { turnId: 'turn-1', kind: 'restart' } } },
      { stagedTargetSelection: STAGED }
    )
    expect(claim).toEqual({ targetSelection: undefined, inheritedFromStaged: false })

    const plain = resolveAdmittedTargetSelection({ body: {} }, { stagedTargetSelection: STAGED })
    expect(plain).toEqual({ targetSelection: STAGED, inheritedFromStaged: true })
  })
})
