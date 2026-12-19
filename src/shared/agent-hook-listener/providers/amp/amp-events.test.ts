import { expect, it } from 'vitest'
import {
  agentMainAgentVerdict,
  agentVerdictDisplayMark
} from '../../../agent-status/lifecycle/agent-main-agent-verdict'
import { createHookListenerState, type HookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'

function ampHook(
  state: HookListenerState,
  hookEventName: string,
  payload: Record<string, unknown>
) {
  return normalizeHookPayload(
    state,
    'amp',
    {
      paneKey: PANE_KEY,
      env: 'env-1',
      hook_event_name: hookEventName,
      payload: { hook_event_name: hookEventName, ...payload }
    },
    'env-1'
  )
}

it('marks Amp agent.end with status error as failed while keeping done and cancelled distinct', () => {
  const failed = ampHook(createHookListenerState(), 'agent.end', {
    threadId: 'T-1',
    id: 'm-1',
    message: 'run tests',
    status: 'error'
  })?.payload
  expect(failed).toBeDefined()
  if (!failed) {
    return
  }
  expect(failed.state).toBe('done')
  expect(agentMainAgentVerdict(failed)).toBe('failure')
  expect(agentVerdictDisplayMark(failed)).toBe('failed')
  expect(failed.interrupted).toBeUndefined()

  const cancelled = ampHook(createHookListenerState(), 'agent.end', {
    threadId: 'T-2',
    id: 'm-2',
    message: 'run tests',
    status: 'cancelled'
  })?.payload
  expect(cancelled).toBeDefined()
  if (!cancelled) {
    return
  }
  expect(cancelled.state).toBe('done')
  expect(agentMainAgentVerdict(cancelled)).toBe('cancellation')
  expect(agentVerdictDisplayMark(cancelled)).toBe('interrupted')
  expect(cancelled.interrupted).toBe(true)

  const done = ampHook(createHookListenerState(), 'agent.end', {
    threadId: 'T-3',
    id: 'm-3',
    message: 'run tests',
    status: 'done'
  })?.payload
  expect(done).toBeDefined()
  if (!done) {
    return
  }
  expect(done.state).toBe('done')
  expect(agentMainAgentVerdict(done)).toBeNull()
  expect(agentVerdictDisplayMark(done)).toBeNull()
})
