import { describe, expect, it } from 'vitest'
import {
  NEW_WORKTREE_BLANK_AGENT,
  resolveNewWorktreeAgentSelection,
  withProjectDefaultAgent
} from './new-worktree-agent-selection'

describe('withProjectDefaultAgent', () => {
  it('selects the project default before host settings load', () => {
    const resolution = resolveNewWorktreeAgentSelection({
      visible: true,
      selectedAgent: NEW_WORKTREE_BLANK_AGENT,
      agentOverridden: false,
      runtimeSettings: withProjectDefaultAgent(null, 'codex'),
      detectedAgentIds: null
    })
    expect(resolution.selectedAgent.id).toBe('codex')
  })

  it('layers the project default over loaded host settings and keeps the rest', () => {
    expect(
      withProjectDefaultAgent(
        { defaultTuiAgent: 'claude', disabledTuiAgents: ['opencode'] },
        'codex'
      )
    ).toEqual({ defaultTuiAgent: 'codex', disabledTuiAgents: ['opencode'] })
  })

  it('leaves host settings alone without a project default', () => {
    const host = { defaultTuiAgent: 'claude' as const }
    expect(withProjectDefaultAgent(host, undefined)).toBe(host)
    expect(withProjectDefaultAgent(null, undefined)).toBeNull()
  })
})
