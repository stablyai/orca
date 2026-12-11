import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionMutationEnvelope } from '../../../../shared/agent-session/agent-session-wire'
import { CancelParams } from '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import { backgroundStopRequestedSince } from '../termination/background-stop-requests'
import { cancelPlan } from './structured-agent-session-mutation-plans'
import { runTargetedCancel } from './structured-agent-session-targeted-cancel'
import type { AgentSessionTurnContext } from './structured-agent-session-turns'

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
  afterEach(() => {
    vi.useRealTimers()
  })

  it('is recorded before its serialized mutation runs', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    cancelPlan({
      envelope: envelope('session-stop-before-queue'),
      scope: 'background-tasks'
    })
    expect(backgroundStopRequestedSince('session-stop-before-queue', 10_000)).toBe(true)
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

  it('refuses Dismiss before adapter dispatch when the provider does not support local dismissal', async () => {
    const stopBackgroundTasks = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests the adapter supportsDismiss gate only
    const ctx = {
      sessionId: 'claude-session',
      fence: 1,
      adapter: {
        backgroundTaskStops: () => ({ supportsTaskStop: true, supportsStopAll: true }),
        stopBackgroundTasks
      }
    } as unknown as AgentSessionTurnContext

    await expect(
      runTargetedCancel(ctx, {
        clientOperationId: 'op',
        turnId: 'background-tasks',
        scope: 'background-tasks',
        taskId: 'task-1',
        dismiss: true
      })
    ).resolves.toEqual({ ok: true, value: { turnId: 'background-tasks', cancelled: false } })
    expect(stopBackgroundTasks).not.toHaveBeenCalled()
  })

  it('requires CancelParams dismiss to name one background task', () => {
    const base = {
      envelope: { ...envelope('session-1'), payloadFingerprint: '0'.repeat(64) }
    }
    expect(CancelParams.safeParse({ ...base, dismiss: true }).success).toBe(false)
    expect(
      CancelParams.safeParse({
        ...base,
        turnId: 'background-tasks',
        scope: 'background-tasks',
        dismiss: true
      }).success
    ).toBe(false)
    expect(
      CancelParams.safeParse({
        ...base,
        turnId: 'background-tasks',
        scope: 'background-tasks',
        taskId: 'acp-task:sh_1',
        dismiss: true
      }).success
    ).toBe(true)
  })
})
