import { describe, expect, it } from 'vitest'
import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import type { AgentSessionRestartActivity } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-activity'
import { automaticallyContinuable } from './agent-session-recovery-automatic-ledger'

const ledger = { taken: {}, passed: [], dismissed: [] }

function cut(activity: AgentSessionRestartActivity): AgentSessionResumeMarker {
  return {
    sessionId: 'chat',
    work: { kind: 'turn', id: 't1' },
    recordedAt: 1,
    trigger: 'quit',
    providerHandleRoot: 'root',
    teardownId: 'teardown',
    activity
  }
}

describe('automatic continuation after a restart', () => {
  it('starts no agent for a chat only waiting on its person, but resumes its cut background work', () => {
    const question = { kind: 'question' as const, label: 'Which branch?' }
    expect(
      automaticallyContinuable(
        ledger,
        cut({ state: 'blocked', prompts: [question], tasks: [] }),
        10
      )
    ).toBe(false)
    expect(
      automaticallyContinuable(
        ledger,
        cut({
          state: 'blocked',
          prompts: [question],
          tasks: [{ kind: 'command', label: 'build' }]
        }),
        10
      )
    ).toBe(true)
    // A cut subagent may be the one asking: it waits with the prompt.
    expect(
      automaticallyContinuable(
        ledger,
        cut({ state: 'blocked', prompts: [question], tasks: [{ kind: 'agent', label: 'review' }] }),
        10
      )
    ).toBe(false)
  })

  it('resumes a Claude chat whose question the restart cut, so Claude asks it again', () => {
    const question = { kind: 'question' as const, label: 'Which branch?' }
    expect(
      automaticallyContinuable(
        ledger,
        cut({ state: 'blocked', prompts: [question], tasks: [], claudeQuestionInterrupted: true }),
        10
      )
    ).toBe(true)
  })
})
