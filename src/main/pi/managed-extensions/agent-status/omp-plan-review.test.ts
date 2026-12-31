import { describe, expect, it, vi } from 'vitest'

import { createHookListenerState } from '#shared/agent-hook-listener/listener-state'
import { normalizePiCompatibleEvent } from '#shared/agent-hook-listener/providers/pi-family/pi-family-events'
import {
  createAgentStatusExtensionHarness,
  type HookContext
} from './agent-status-extension-test-harness'

function createOmpPlanReviewContext(isIdle: () => boolean): HookContext {
  return {
    isIdle,
    resolvePlanReview: () => true,
    ui: {
      onTerminalInput: () => () => {}
    }
  }
}

describe('OMP plan review resolution status', () => {
  it('keeps the pane working when plan review resolves during an active subagent', async () => {
    const harness = createAgentStatusExtensionHarness({ kind: 'omp' })
    const posted = (): Record<string, unknown>[] =>
      harness.fetchMock.mock.calls.map((call) => JSON.parse(String(call[1]?.body)).payload)
    const ctx = createOmpPlanReviewContext(() => true)

    await harness.callHook('session_start', { reason: 'startup' }, ctx)
    await harness.callHook('agent_start', {}, ctx)
    harness.emitPiEvent('task:subagent:lifecycle', {
      id: 'worker-1',
      status: 'started',
      agent: 'explore'
    })
    await harness.callHook('agent_end', { messages: [] }, ctx)
    await harness.callHook(
      'plan_review_requested',
      { reviewId: 'rev-1', planContent: '# Plan', options: [{ id: 'approve', label: 'Approve' }] },
      ctx
    )
    await harness.callHook('plan_review_resolved', { reviewId: 'rev-1' }, ctx)

    await vi.waitFor(() => expect(posted().at(-1)?.hook_event_name).toBe('plan_review_resolved'))
    const payload = posted().at(-1) ?? {}
    expect(payload.is_idle).toBe(false)

    const listener = createHookListenerState()
    const status = normalizePiCompatibleEvent(
      listener,
      'omp',
      payload.hook_event_name,
      '',
      'pane-1',
      payload
    )
    expect(status?.state).toBe('working')
  })

  it('falls back to turn-in-flight state when ctx.isIdle throws on resolution', async () => {
    const harness = createAgentStatusExtensionHarness({ kind: 'omp' })
    const posted = (): Record<string, unknown>[] =>
      harness.fetchMock.mock.calls.map((call) => JSON.parse(String(call[1]?.body)).payload)
    const throwingCtx = createOmpPlanReviewContext(() => {
      throw new Error('runner invalidated')
    })

    await harness.callHook('session_start', { reason: 'startup' }, throwingCtx)
    await harness.callHook('agent_start', {}, throwingCtx)
    await harness.callHook(
      'plan_review_requested',
      { reviewId: 'rev-2', planContent: '# Plan', options: [{ id: 'approve', label: 'Approve' }] },
      throwingCtx
    )
    await harness.callHook('plan_review_resolved', { reviewId: 'rev-2' }, throwingCtx)

    await vi.waitFor(() => expect(posted().at(-1)?.hook_event_name).toBe('plan_review_resolved'))
    const payload = posted().at(-1) ?? {}
    expect(payload.is_idle).toBe(false)

    const listener = createHookListenerState()
    const status = normalizePiCompatibleEvent(
      listener,
      'omp',
      payload.hook_event_name,
      '',
      'pane-1',
      payload
    )
    expect(status?.state).toBe('working')
  })

  it('reports done when plan review resolves while idle with no active subagents', async () => {
    const harness = createAgentStatusExtensionHarness({ kind: 'omp' })
    const posted = (): Record<string, unknown>[] =>
      harness.fetchMock.mock.calls.map((call) => JSON.parse(String(call[1]?.body)).payload)
    const ctx = createOmpPlanReviewContext(() => true)

    await harness.callHook('session_start', { reason: 'startup' }, ctx)
    await harness.callHook(
      'plan_review_requested',
      { reviewId: 'rev-3', planContent: '# Plan', options: [{ id: 'approve', label: 'Approve' }] },
      ctx
    )
    await harness.callHook('plan_review_resolved', { reviewId: 'rev-3' }, ctx)

    await vi.waitFor(() => expect(posted().at(-1)?.hook_event_name).toBe('plan_review_resolved'))
    const payload = posted().at(-1) ?? {}
    expect(payload.is_idle).toBe(true)

    const listener = createHookListenerState()
    const status = normalizePiCompatibleEvent(
      listener,
      'omp',
      payload.hook_event_name,
      '',
      'pane-1',
      payload
    )
    expect(status?.state).toBe('done')
  })
})
