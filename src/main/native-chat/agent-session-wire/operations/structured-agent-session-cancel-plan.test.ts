import { describe, expect, it } from 'vitest'
import type { AgentSessionMutationEnvelope } from '../../../../shared/agent-session/agent-session-wire'
import { backgroundStopRequestedSince } from '../termination/background-stop-requests'
import { cancelPlan } from './structured-agent-session-mutation-plans'

function envelope(sessionId: string): AgentSessionMutationEnvelope {
  return {
    sessionId,
    clientOperationId: 'op',
    expectedRuntimeFence: null,
    payloadFingerprint: 'fp'
  }
}

// Planned before the session queue, so a completion handled while the Stop waits still reads it.
describe('a background Stop request', () => {
  it('is recorded before its serialized mutation runs', () => {
    const since = Date.now()
    cancelPlan({
      envelope: envelope('session-stop-before-queue'),
      scope: 'background-tasks'
    })
    expect(backgroundStopRequestedSince('session-stop-before-queue', since)).toBe(true)
  })

  it('records nothing for a Dismiss, which only settles a stale record', () => {
    cancelPlan({
      envelope: envelope('session-dismiss-not-a-stop'),
      scope: 'background-tasks',
      taskId: 'task-1',
      dismiss: true
    })
    expect(backgroundStopRequestedSince('session-dismiss-not-a-stop', 0)).toBe(false)
  })
})
