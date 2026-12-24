import { describe, expect, it } from 'vitest'
import { carriedEndPredatesProcess, hookAgentForTerminalAgent } from './restored-agent-status'

describe('restored agent status helpers', () => {
  it('compares Claude launch modes through their hook agent', () => {
    expect(hookAgentForTerminalAgent('claude-agent-teams')).toBe('claude')
    expect(hookAgentForTerminalAgent('openclaude')).toBe('claude')
    expect(hookAgentForTerminalAgent('codex')).toBe('codex')
    expect(hookAgentForTerminalAgent(null)).toBeNull()
  })

  it('rejects a process-less carried end that predates this process', () => {
    expect(carriedEndPredatesProcess({ turnEndedAt: 100 }, 200)).toBe(true)
    expect(carriedEndPredatesProcess({ turnEndedAt: 200 }, 200)).toBe(false)
    expect(
      carriedEndPredatesProcess(
        {
          turnEndedAt: 100,
          hostTurn: { owner: 'claude:s1', currentTurnKey: 'turn:1' }
        },
        200
      )
    ).toBe(false)
    expect(carriedEndPredatesProcess({ turnEndedAt: 100 }, null)).toBe(false)
  })
})
