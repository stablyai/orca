import { describe, expect, it } from 'vitest'
import { resolveGroupAddress } from './group-addressing'
import type { OrchestrationAddressableAgent } from './structured-worker-group-addressing'

const noStatus = () => null
const noCustomAgents = () => false

describe('resolveGroupAddress', () => {
  it('routes mixed-case custom agent ids strictly by exact case and never misroutes to lowercase or built-ins', () => {
    const both: OrchestrationAddressableAgent[] = [
      { handle: 'w_upper', worktreeId: 'wt-1', agentIdentity: 'MyBot' },
      { handle: 'w_lower', worktreeId: 'wt-1', agentIdentity: 'mybot' }
    ]

    expect(resolveGroupAddress('@MyBot', 'coord', both, noStatus, noCustomAgents)).toEqual([
      'w_upper'
    ])
    expect(resolveGroupAddress('@MYBOT', 'coord', both, noStatus, noCustomAgents)).toEqual([])
    expect(resolveGroupAddress('@MyBot', 'w_upper', both, noStatus, noCustomAgents)).toEqual([])

    const lowerOnly: OrchestrationAddressableAgent[] = [
      { handle: 'w_lower', worktreeId: 'wt-1', agentIdentity: 'mybot' }
    ]
    expect(resolveGroupAddress('@MyBot', 'coord', lowerOnly, noStatus, noCustomAgents)).toEqual([])

    const upperOnly: OrchestrationAddressableAgent[] = [
      { handle: 'w_upper', worktreeId: 'wt-1', agentIdentity: 'MyBot' }
    ]
    expect(resolveGroupAddress('@MyBot', 'coord', upperOnly, noStatus, noCustomAgents)).toEqual([
      'w_upper'
    ])

    const builtInClaudeOnly: OrchestrationAddressableAgent[] = [
      { handle: 'w_claude', worktreeId: 'wt-1', agentIdentity: 'claude' }
    ]
    expect(
      resolveGroupAddress('@Claude', 'coord', builtInClaudeOnly, noStatus, (id) => id === 'Claude')
    ).toEqual([])

    const withCustomClaude: OrchestrationAddressableAgent[] = [
      ...builtInClaudeOnly,
      { handle: 'w_custom_claude', worktreeId: 'wt-1', agentIdentity: 'Claude' }
    ]
    expect(
      resolveGroupAddress('@Claude', 'coord', withCustomClaude, noStatus, noCustomAgents)
    ).toEqual(['w_custom_claude'])
    expect(
      resolveGroupAddress('@Claude', 'w_custom_claude', withCustomClaude, noStatus, noCustomAgents)
    ).toEqual([])
  })
})
