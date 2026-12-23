import { describe, expect, it } from 'vitest'
import { onlyAttachTarget } from './attach-target'

const agent = (handle: string) => ({ handle, connected: true, agentIdentity: 'claude' })
const shell = (handle: string) => ({ handle, connected: true })

// Typing goes to the terminal this returns, so a wrong one gives orders to the wrong agent.
describe('attach target', () => {
  it('refuses several live agents and names each', () => {
    expect(() =>
      onlyAttachTarget([agent('term_a'), agent('term_b'), shell('term_c')], false)
    ).toThrow(/--terminal:\n {2}term_a {2}claude\n {2}term_b {2}claude$/)
  })

  it('refuses several terminals when no agent is known, and a cut-off list', () => {
    expect(() => onlyAttachTarget([shell('term_a'), shell('term_b')], false)).toThrow('term_b')
    expect(() => onlyAttachTarget([agent('term_a')], true)).toThrow('--worktree')
  })

  it('takes the only live agent, not one that ended', () => {
    const ended = [
      { ...agent('term_a'), connected: false },
      { ...agent('term_b'), verdict: 'exited' }
    ]
    expect(onlyAttachTarget([...ended, shell('term_c'), agent('term_d')], false).handle).toBe(
      'term_d'
    )
    expect(() => onlyAttachTarget(ended, false)).toThrow('No agent terminal')
  })
})
