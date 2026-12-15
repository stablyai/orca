import { describe, expect, it } from 'vitest'
import type {
  ResumeCandidate,
  ResumeFailure
} from '../../native-chat-recovery/tree/native-chat-resume-on-restart-grouping'
import {
  EMPTY_RESUME_HOST,
  summarizeAttention,
  summarizeResumeHost,
  type ResumeHostSummary
} from './attention-summary'

const chat = (sessionId: string): ResumeCandidate => ({
  sessionId,
  workspaceId: 'example-workspace',
  agent: 'claude',
  trigger: 'update',
  latestPrompt: 'Example prompt',
  recordedAt: 1
})

const failure = (
  sessionId: string,
  outcome: ResumeFailure['outcome'],
  retryable?: boolean
): ResumeFailure => ({
  ...chat(sessionId),
  failedAt: 2,
  outcome,
  reason: 'agent_session_restart_request_failed',
  ...(retryable === undefined ? {} : { retryable })
})

const host = (overrides: Partial<ResumeHostSummary>): ResumeHostSummary => ({
  ...EMPTY_RESUME_HOST,
  ...overrides
})

describe('summarizeResumeHost', () => {
  it('counts offered agents and keeps failures separate', () => {
    const summary = summarizeResumeHost(
      { candidates: [chat('a'), chat('b')], failed: [failure('c', 'refused')] },
      null
    )
    expect(summary.pendingIds).toEqual(['a', 'b'])
    expect(summary.failureIds).toEqual(['c'])
    expect(summary.retryIds).toEqual(['c'])
    expect(summary.unconfirmed).toBe(false)
    expect(summary.running).toBeNull()
  })

  it('never offers a retry for an agent that may still be working or cannot run again', () => {
    const summary = summarizeResumeHost(
      {
        candidates: [],
        failed: [failure('a', 'unconfirmed'), failure('b', 'refused', false)]
      },
      null
    )
    expect(summary.failureIds).toEqual(['a', 'b'])
    expect(summary.retryIds).toEqual([])
    expect(summary.unconfirmed).toBe(true)
  })

  it('never offers Resume for an offered agent that may still be working', () => {
    const summary = summarizeResumeHost(
      { candidates: [chat('a'), chat('b')], failed: [failure('b', 'unconfirmed')] },
      null
    )
    expect(summary.pendingIds).toEqual(['a'])
    expect(summary.failureIds).toEqual(['b'])
    expect(summary.retryIds).toEqual([])
  })
})

describe('summarizeAttention', () => {
  it('adds agents to resume across every computer into one count', () => {
    const result = summarizeAttention(
      [host({ pendingIds: ['a', 'b', 'c'] }), host({ pendingIds: ['d', 'e', 'f', 'g', 'h'] })],
      []
    )
    expect(result).toEqual({
      headline: { kind: 'resume', count: 8 },
      dot: false
    })
  })

  it('shows the dot when a failure or an update waits behind the agent count', () => {
    const pending = host({ pendingIds: ['a'] })
    expect(summarizeAttention([pending, host({ failureIds: ['b'] })], []).dot).toBe(true)
    expect(summarizeAttention([pending], [{ attention: false, count: 1 }]).dot).toBe(true)
  })

  it('falls back to progress, then failures, then a finished run', () => {
    expect(
      summarizeAttention(
        [host({ running: { done: 1, total: 3 } }), host({ running: { done: 1, total: 2 } })],
        []
      ).headline
    ).toEqual({ kind: 'resuming', done: 2, total: 5 })
    expect(summarizeAttention([host({ failureIds: ['a', 'b'] })], [])).toEqual({
      headline: { kind: 'failed', count: 2, unconfirmed: false },
      dot: false
    })
    expect(summarizeAttention([host({ resumed: 4 })], [{ attention: false, count: 1 }])).toEqual({
      headline: { kind: 'resumed', count: 4 },
      dot: true
    })
  })

  it('counts updates when no agent waits, with the dot only for one that needs the person', () => {
    expect(
      summarizeAttention(
        [],
        [
          { attention: false, count: 1 },
          { attention: false, count: 1 }
        ]
      )
    ).toEqual({
      headline: { kind: 'updates', count: 2, attention: 0 },
      dot: false
    })
    expect(
      summarizeAttention(
        [],
        [
          { attention: false, count: 1 },
          { attention: true, count: 1 }
        ]
      ).dot
    ).toBe(true)
  })

  it('never calls an agent that may still be working failed', () => {
    expect(
      summarizeAttention(
        [host({ failureIds: ['a'] }), host({ failureIds: ['b'], unconfirmed: true })],
        []
      ).headline
    ).toEqual({ kind: 'failed', count: 2, unconfirmed: true })
  })

  it('counts each agent CLI update, not the list that holds them', () => {
    expect(
      summarizeAttention(
        [],
        [
          { attention: false, count: 1 },
          { attention: false, count: 3 }
        ]
      ).headline
    ).toEqual({ kind: 'updates', count: 4, attention: 0 })
  })

  it('counts which updates need the person: one failure, mixed, and completed or running', () => {
    expect(summarizeAttention([], [{ attention: true, count: 1 }])).toEqual({
      headline: { kind: 'updates', count: 1, attention: 1 },
      dot: true
    })
    expect(
      summarizeAttention(
        [],
        [
          { attention: true, count: 1 },
          { attention: true, count: 3, attentionCount: 1 },
          { attention: false, count: 1 }
        ]
      ).headline
    ).toEqual({ kind: 'updates', count: 5, attention: 2 })
    expect(
      summarizeAttention([], [{ attention: false, count: 3, attentionCount: 0 }]).headline
    ).toEqual({ kind: 'updates', count: 3, attention: 0 })
  })

  it('hides the pill when nothing is pending', () => {
    expect(summarizeAttention([EMPTY_RESUME_HOST], [])).toEqual({
      headline: null,
      dot: false
    })
  })
})
