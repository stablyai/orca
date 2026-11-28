import { describe, expect, it, vi } from 'vitest'

import {
  createAgentStatusExtensionHarness,
  type AgentStatusExtensionHarness
} from '../../../main/pi/managed-extensions/agent-status/agent-status-extension-test-harness'
import { startAsync } from '../../../main/pi/managed-extensions/agent-status/agent-status-subagent-event-fixtures'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../agent-status/contracts/agent-status-freshness'
import { AGENT_STATUS_2A_CURRENT_PRODUCER_MODE } from '../../agent-status/transport/agent-status-legacy-adapter'
import type { AgentHookEventPayload } from '../listener-event'
import { admitLegacyAgentStatus, createHookListenerState } from '../listener-state'
import { normalizeHookPayload } from '../normalization/normalize-hook-payload'
import { resolveCancelVerdictLatch } from './agent-hook-cancel-verdict-latch'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
const CANCELLED_AT = 1_000_000

const cancelledPiRow = {
  paneKey: PANE_KEY,
  connectionId: null,
  hookEventName: 'agent_end',
  receivedAt: CANCELLED_AT,
  payload: { state: 'done', interrupted: true, prompt: '', agentType: 'pi' }
} satisfies AgentHookEventPayload & { receivedAt: number }

async function normalizedStart(
  emit: (harness: AgentStatusExtensionHarness) => void
): Promise<AgentHookEventPayload> {
  const harness = createAgentStatusExtensionHarness({
    kind: 'pi',
    env: { ORCA_PANE_KEY: PANE_KEY }
  })
  emit(harness)
  await vi.waitFor(() => expect(harness.fetchMock).toHaveBeenCalledTimes(1))
  const body: unknown = JSON.parse(String(harness.fetchMock.mock.calls[0]?.[1]?.body))
  const event = normalizeHookPayload(createHookListenerState(), 'pi', body, 'env-1')
  if (!event) {
    throw new Error('expected the start post to normalize')
  }
  return event
}

describe('resolveCancelVerdictLatch after a Pi cancel', () => {
  const withinWindow = CANCELLED_AT + 5_000

  it('applies only a live background subagent start within the window', async () => {
    const backgroundStart = await normalizedStart((harness) =>
      startAsync(harness, 'bg-1', 'uploader')
    )
    expect(resolveCancelVerdictLatch(cancelledPiRow, backgroundStart, withinWindow)).toEqual({
      hold: false,
      event: backgroundStart
    })

    // An OMP lifecycle start may belong to the cancelled turn, so it stays held.
    const lifecycleStart = await normalizedStart((harness) =>
      harness.emitPiEvent('task:subagent:lifecycle', { id: 'task-1', status: 'started' })
    )
    expect(resolveCancelVerdictLatch(cancelledPiRow, lifecycleStart, withinWindow)).toEqual({
      hold: true
    })

    const replayedStart = { ...backgroundStart, isReplay: true }
    expect(resolveCancelVerdictLatch(cancelledPiRow, replayedStart, withinWindow)).toEqual({
      hold: true
    })
  })

  // The held-turn repost comes 10 minutes later, past the window; it must not resurrect the held child.
  it('keeps a roster repost from reopening the cancelled row or adding a held child', async () => {
    vi.useFakeTimers()
    try {
      const harness = createAgentStatusExtensionHarness({
        kind: 'omp',
        env: { ORCA_PANE_KEY: PANE_KEY }
      })
      await harness.callHook('agent_start')
      await harness.callHook('agent_end', {}, { isIdle: () => true })
      await vi.advanceTimersByTimeAsync(0)
      harness.emitPiEvent('task:subagent:lifecycle', { id: 'task-1', status: 'started' })
      await vi.advanceTimersByTimeAsync(AGENT_STATUS_STALE_AFTER_MS / 3)
      const bodies: { hookEventName?: string; payload: Record<string, unknown> }[] =
        harness.fetchMock.mock.calls.map((call) => JSON.parse(String(call[1]?.body)))
      const [start, , lateStart, repost] = bodies
      const agentType = normalizeHookPayload(createHookListenerState(), 'omp', start, 'env-1')!
        .payload.agentType
      const cancelled = {
        ...cancelledPiRow,
        payload: {
          ...cancelledPiRow.payload,
          agentType,
          mainAgent: { state: 'done', outcome: 'cancellation', stateStartedAt: CANCELLED_AT }
        }
      } satisfies AgentHookEventPayload & { receivedAt: number }
      const afterWindow = CANCELLED_AT + AGENT_STATUS_STALE_AFTER_MS / 3

      // Desktop restates the host row; a relay restates the late start it cached.
      const desktop = createHookListenerState()
      admitLegacyAgentStatus(
        desktop,
        'main-status-update',
        cancelled,
        AGENT_STATUS_2A_CURRENT_PRODUCER_MODE
      )
      const relay = createHookListenerState()
      admitLegacyAgentStatus(
        relay,
        'relay-status-cache',
        normalizeHookPayload(relay, 'omp', lateStart, 'env-1')!,
        AGENT_STATUS_2A_CURRENT_PRODUCER_MODE
      )
      // A model switch restates the same row and live roster as the repost.
      const modelSelect = {
        ...repost,
        ...(repost?.hookEventName ? { hookEventName: 'model_select' } : {}),
        payload: { ...repost?.payload, hook_event_name: 'model_select', model: 'openai/gpt-5.5' }
      }
      const restated = [desktop, relay].flatMap((state) =>
        [repost, modelSelect].map((body) => normalizeHookPayload(state, 'omp', body, 'env-1')!)
      )
      const shown = {
        ...cancelled,
        payload: { ...cancelled.payload, subagents: restated[0]!.payload.subagents }
      }
      // Either restatement keeps the cancel verdict and shows only children the row already showed.
      for (const [row, expectedChildren] of [
        [cancelled, []],
        [shown, ['task-1']]
      ] as const) {
        for (const event of restated) {
          expect(event.payload.subagents?.map((child) => child.id)).toEqual(['task-1'])
          const decision = resolveCancelVerdictLatch(row, event, afterWindow)
          const applied: AgentHookEventPayload = decision.hold ? row : decision.event
          expect(applied.payload.mainAgent).toEqual(cancelled.payload.mainAgent)
          expect(applied.payload.subagents?.map((child) => child.id) ?? []).toEqual(
            expectedChildren
          )
        }
      }
    } finally {
      vi.useRealTimers()
    }
  })
})
