import { expect, it } from 'vitest'
import { agentMainAgentVerdict } from '../../../agent-status/lifecycle/agent-main-agent-verdict'
import {
  admitLegacyAgentStatus,
  createHookListenerState,
  type HookListenerState
} from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'

function cursorHook(state: HookListenerState, payload: Record<string, unknown>) {
  return normalizeHookPayload(
    state,
    'cursor',
    { paneKey: PANE_KEY, env: 'env-1', payload: JSON.stringify(payload) },
    'env-1'
  )
}

it('marks a Cursor stop with status error as failed and status aborted as cancelled', () => {
  const verdictFor = (status: string) => {
    const row = cursorHook(createHookListenerState(), {
      hook_event_name: 'stop',
      status,
      loop_count: 0
    })
    expect(row?.payload.state).toBe('done')
    return agentMainAgentVerdict(row!.payload)
  }

  expect(verdictFor('error')).toBe('failure')
  expect(verdictFor('aborted')).toBe('cancellation')
  expect(verdictFor('completed')).toBeNull()
})

it('keeps the failure verdict when Cursor sends afterAgentResponse after an errored stop', () => {
  const state = createHookListenerState()
  const stop = cursorHook(state, { hook_event_name: 'stop', status: 'error', loop_count: 0 })
  admitLegacyAgentStatus(state, 'main-status-update', stop!, {
    kind: 'current-producer',
    servingReadiness: { servingReady: true }
  })

  const lateResponse = cursorHook(state, {
    hook_event_name: 'afterAgentResponse',
    text: 'partial reply'
  })

  expect(lateResponse?.payload.state).toBe('done')
  expect(agentMainAgentVerdict(lateResponse!.payload)).toBe('failure')
})

it('keeps the cancellation verdict when Cursor sends afterAgentResponse after an aborted stop', () => {
  const state = createHookListenerState()
  const stop = cursorHook(state, { hook_event_name: 'stop', status: 'aborted', loop_count: 0 })
  admitLegacyAgentStatus(state, 'main-status-update', stop!, {
    kind: 'current-producer',
    servingReadiness: { servingReady: true }
  })

  const late = cursorHook(state, { hook_event_name: 'afterAgentResponse', text: 'partial reply' })

  expect(late?.payload.state).toBe('done')
  expect(late?.payload.interrupted).toBe(true)
  expect(agentMainAgentVerdict(late!.payload)).toBe('cancellation')
})
