import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionMutationEnvelope } from '../../../../shared/agent-session/agent-session-wire'
import { CancelParams } from '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import {
  backgroundDismissedSince,
  backgroundStopRequestedSince
} from '../termination/background-stop-requests'
import { cancelStructuredAgentSessionTurn } from './structured-agent-session-host-mutations'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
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

  it('records a scoped Stop at entry before its queued serialized mutation runs, while cancelPlan stays pure', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    cancelPlan({
      envelope: envelope('session-plan-is-pure'),
      scope: 'background-tasks'
    })
    expect(backgroundStopRequestedSince('session-plan-is-pure', 0)).toBe(false)

    const queued: (() => Promise<unknown>)[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests serialize ordering at entry only
    const context = {
      deps: {},
      serialize: (_sessionId: string, task: () => Promise<unknown>) => {
        queued.push(task)
        return new Promise(() => {})
      }
    } as unknown as StructuredAgentSessionMutationContext
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: caller is unused while queued
    const caller = { callerKey: 'user' } as StructuredAgentSessionCaller

    void cancelStructuredAgentSessionTurn(context, caller, {
      envelope: envelope('session-stop-before-queue'),
      scope: 'background-tasks'
    })
    expect(queued).toHaveLength(1)
    expect(backgroundStopRequestedSince('session-stop-before-queue', 10_000)).toBe(true)

    void cancelStructuredAgentSessionTurn(context, caller, {
      envelope: envelope('session-dismiss-not-a-stop'),
      scope: 'background-tasks',
      taskId: 'task-1',
      dismiss: true
    })
    expect(backgroundStopRequestedSince('session-dismiss-not-a-stop', 0)).toBe(false)
    expect(backgroundDismissedSince('session-dismiss-not-a-stop', 0)).toBe(false)
  })

  it('refuses Dismiss before adapter dispatch when the provider does not support local dismissal or the task is stoppable', async () => {
    const dismissBackgroundTask = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests the adapter supportsDismiss gate only
    const ctx = {
      sessionId: 'claude-session',
      fence: 1,
      adapter: {
        backgroundTaskStops: () => ({ supportsTaskStop: true, supportsStopAll: true }),
        dismissBackgroundTask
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
    expect(dismissBackgroundTask).not.toHaveBeenCalled()

    // A stoppable task cannot bypass Stop via dismiss: true even when supportsDismiss is true.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests the stoppable-target gate only
    const stoppableCtx = {
      sessionId: 'acp-session',
      fence: 1,
      adapter: {
        backgroundTaskStops: () => ({
          supportsTaskStop: true,
          supportsStopAll: false,
          supportsDismiss: true
        }),
        dismissBackgroundTask
      }
    } as unknown as AgentSessionTurnContext
    await expect(
      runTargetedCancel(stoppableCtx, {
        clientOperationId: 'op-bypass',
        turnId: 'background-tasks',
        scope: 'background-tasks',
        taskId: 'acp-task:sh_1',
        dismiss: true,
        childWork: () => [
          {
            id: 'child-1',
            providerId: 'acp-task:sh_1',
            membership: 'live',
            stoppable: true
          } as never
        ]
      })
    ).resolves.toEqual({ ok: true, value: { turnId: 'background-tasks', cancelled: false } })
    expect(dismissBackgroundTask).not.toHaveBeenCalled()
  })

  it('persists dismiss via journal.appendItem with operationReceipt, returns unknown on failure, and replays journal-row receipts', async () => {
    const appendItem = vi
      .fn()
      .mockRejectedValueOnce(new Error('SQLITE_BUSY'))
      .mockResolvedValueOnce({ cursor: { epoch: 'ep-1', sequence: 3 }, itemId: 'i1', revision: 2 })
    const commitAlone = vi.fn()
    const receipt = { isCommitted: () => false, commitAlone }
    const dismissBackgroundTask = vi.fn(async (input) => {
      const wrote = await input.persist({
        identity: {
          provider: 'legacy',
          agent: 'opencode',
          sessionId: 'oc-session',
          recordId: 'bg:1'
        },
        body: { kind: 'message', role: 'system', blocks: [] },
        turnScope: { kind: 'thread' },
        observedAt: 100
      })
      return { cancelled: wrote }
    })
    const loggerWarn = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests dismiss host journal/receipt wiring
    const ctx = {
      sessionId: 'oc-session',
      fence: 1,
      journal: { appendItem },
      logger: { warn: loggerWarn },
      adapter: {
        backgroundTaskStops: () => ({
          supportsTaskStop: false,
          supportsStopAll: false,
          supportsDismiss: true
        }),
        dismissBackgroundTask
      },
      operationReceipt: receipt
    } as unknown as AgentSessionTurnContext
    const params = {
      clientOperationId: 'op-1',
      turnId: 'background-tasks',
      scope: 'background-tasks' as const,
      taskId: 'acp-task:sh_1',
      dismiss: true as const
    }

    const first = await runTargetedCancel(ctx, params)
    expect(first.ok).toBe(false)
    if (!first.ok) {
      expect(first.refusal.code).toBe('agent_session_operation_unknown')
    }
    expect(commitAlone).not.toHaveBeenCalled()

    await expect(runTargetedCancel(ctx, params)).resolves.toEqual({
      ok: true,
      value: { turnId: 'background-tasks', cancelled: true }
    })
    expect(appendItem).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ fence: 1, onlyUnsettledBackgroundTask: true }),
      receipt
    )
    expect(commitAlone).not.toHaveBeenCalled()

    const dismissPlan = cancelPlan({
      envelope: envelope('oc-session'),
      turnId: 'background-tasks',
      scope: 'background-tasks',
      taskId: 'acp-task:sh_1',
      dismiss: true
    })
    const stopPlan = cancelPlan({
      envelope: envelope('oc-session'),
      turnId: 'background-tasks',
      scope: 'background-tasks',
      taskId: 'acp-task:sh_1'
    })
    const outcome = { status: 'succeeded' as const, sessionId: 'oc-session' }
    expect(
      dismissPlan.replay({} as never, outcome, { kind: 'journal-row', epoch: 'ep-1', sequence: 3 })
    ).toEqual({ turnId: 'background-tasks', cancelled: true })
    expect(dismissPlan.replay({} as never, outcome, { kind: 'stop' })).toEqual({
      turnId: 'background-tasks',
      cancelled: true
    })
    expect(
      dismissPlan.replay({} as never, outcome, {
        kind: 'no-op',
        outcome: { kind: 'cancel', cancelled: false }
      })
    ).toEqual({ turnId: 'background-tasks', cancelled: false })
    expect(
      stopPlan.replay({} as never, outcome, { kind: 'journal-row', epoch: 'ep-1', sequence: 3 })
    ).toEqual({ turnId: 'background-tasks', cancelled: false })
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
