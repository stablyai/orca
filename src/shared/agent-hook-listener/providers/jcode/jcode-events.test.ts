import { expect, it } from 'vitest'
import { agentMainAgentVerdict } from '../../../agent-status/lifecycle/agent-main-agent-verdict'
import {
  admitLegacyAgentStatus,
  createHookListenerState,
  type HookListenerState
} from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
const ERRORED_TURN_END = {
  event: 'turn_end',
  session_id: 'session_jc_1',
  status: 'error',
  error: 'provider returned 529 overloaded'
}

function jcodeHook(state: HookListenerState, payload: Record<string, unknown>) {
  return normalizeHookPayload(
    state,
    'jcode',
    { paneKey: PANE_KEY, env: 'env-1', payload: JSON.stringify(payload) },
    'env-1'
  )
}

it('marks a jcode turn that ends with status error as failed and keeps the error as its reply', () => {
  const failed = jcodeHook(createHookListenerState(), ERRORED_TURN_END)!.payload
  expect(failed.state).toBe('done')
  expect(agentMainAgentVerdict(failed)).toBe('failure')
  expect(failed.lastAssistantMessage).toBe('provider returned 529 overloaded')

  const ok = jcodeHook(createHookListenerState(), {
    event: 'turn_end',
    session_id: 'session_jc_1',
    status: 'ok'
  })!.payload
  expect(agentMainAgentVerdict(ok)).toBeNull()
})

it('keeps the failure verdict when jcode ends the session after an errored turn', () => {
  const state = createHookListenerState()
  admitLegacyAgentStatus(state, 'main-status-update', jcodeHook(state, ERRORED_TURN_END)!, {
    kind: 'current-producer',
    servingReadiness: { servingReady: true }
  })

  const sessionEnd = jcodeHook(state, {
    event: 'session_end',
    session_id: 'session_jc_1',
    source: 'close'
  })

  expect(sessionEnd?.payload.state).toBe('done')
  expect(agentMainAgentVerdict(sessionEnd!.payload)).toBe('failure')
})

it('keeps interrupted when jcode ends the session after a cancelled turn', () => {
  const state = createHookListenerState()
  const stopped = jcodeHook(state, {
    event: 'turn_end',
    session_id: 'session_jc_1',
    status: 'ok'
  })!
  admitLegacyAgentStatus(
    state,
    'main-status-update',
    { ...stopped, payload: { ...stopped.payload, interrupted: true } },
    { kind: 'current-producer', servingReadiness: { servingReady: true } }
  )

  const sessionEnd = jcodeHook(state, {
    event: 'session_end',
    session_id: 'session_jc_1',
    source: 'close'
  })

  expect(sessionEnd?.payload.state).toBe('done')
  expect(sessionEnd?.payload.interrupted).toBe(true)
  expect(agentMainAgentVerdict(sessionEnd!.payload)).toBe('cancellation')
})
