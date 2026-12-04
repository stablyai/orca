import { describe, expect, it } from 'vitest'
import {
  parseAgentSessionResumeMarker,
  storedAgentSessionResumeMarker,
  type AgentSessionResumeMarker
} from './agent-session-resume-marker'
import { restartActivityWaitsOnPerson } from '../stopping/agent-session-restart-activity'
import {
  AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE,
  restartContinuationMessage
} from '../stopping/agent-session-restart-continuation'

const marker: AgentSessionResumeMarker = {
  sessionId: 's1',
  work: { kind: 'turn', id: 't1' },
  recordedAt: 10,
  trigger: 'crash',
  providerHandleRoot: 'root',
  teardownId: 'td',
  exitUnproven: true,
  activity: { state: 'working', prompts: [], tasks: [{ kind: 'agent', label: 'a' }] }
}

describe('exitUnproven resume marker storage', () => {
  it('blocks automatic resume on older builds and restores the original activity', () => {
    const stored = storedAgentSessionResumeMarker(marker)

    expect(stored.trigger).toBe('quit')
    expect(restartActivityWaitsOnPerson(stored.activity)).toBe(true)
    expect(parseAgentSessionResumeMarker(stored)).toEqual(marker)
  })
})

describe('exitUnproven activity round trip', () => {
  it('keeps a blocked activity without prompts blocked', () => {
    const blocked = { ...marker, activity: { state: 'blocked' as const, prompts: [], tasks: [] } }

    expect(parseAgentSessionResumeMarker(storedAgentSessionResumeMarker(blocked))).toEqual(blocked)
  })

  it('keeps an absent activity absent', () => {
    const { activity: _activity, ...bare } = marker

    expect(parseAgentSessionResumeMarker(storedAgentSessionResumeMarker(bare))).toEqual(bare)
  })
})

it('round-trips claudeQuestionInterrupted and adds the question note only when it is set', () => {
  const waiting = {
    ...marker,
    activity: {
      state: 'blocked',
      prompts: [{ kind: 'question', label: 'Choose an option' }],
      tasks: []
    }
  } satisfies AgentSessionResumeMarker
  const captured: AgentSessionResumeMarker = {
    ...waiting,
    activity: { ...waiting.activity, claudeQuestionInterrupted: true }
  }

  expect(parseAgentSessionResumeMarker(storedAgentSessionResumeMarker(captured))).toEqual(captured)
  expect(restartContinuationMessage(waiting)).toBe(AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE)
  expect(restartContinuationMessage(captured)).toContain('Treat the question as unanswered')
})
