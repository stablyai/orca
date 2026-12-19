import { expect, it } from 'vitest'
import { agentMainAgentVerdict } from '../../agent-status/lifecycle/agent-main-agent-verdict'
import {
  admitLegacyAgentStatus,
  createHookListenerState,
  type HookListenerState
} from '../listener-state'
import { normalizeHookPayload } from '../normalization/normalize-hook-payload'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'

function compatibleHook(
  state: HookListenerState,
  source: 'codebuddy' | 'qoder' | 'qoder-cn',
  payload: Record<string, unknown>
) {
  const normalized = normalizeHookPayload(
    state,
    source,
    { paneKey: PANE_KEY, env: 'env-1', payload: JSON.stringify(payload) },
    'env-1'
  )
  if (!normalized) {
    throw new Error(`Expected normalized payload for ${source}`)
  }
  return normalized
}

function admit(state: HookListenerState, entry: ReturnType<typeof compatibleHook>) {
  admitLegacyAgentStatus(state, 'main-status-update', entry, {
    kind: 'current-producer',
    servingReadiness: { servingReady: true }
  })
}

it.each(
  (['codebuddy', 'qoder', 'qoder-cn'] as const).flatMap((source) => [
    { source, end: { hook_event_name: 'StopFailure' }, verdict: 'failure' },
    { source, end: { hook_event_name: 'Stop', is_interrupt: true }, verdict: 'cancellation' }
  ])
)(
  'keeps the $verdict verdict when $source emits idle_prompt or SessionEnd',
  ({ source, end, verdict }) => {
    const state = createHookListenerState()
    const ended = compatibleHook(state, source, end)
    expect(agentMainAgentVerdict(ended.payload)).toBe(verdict)
    admit(state, ended)

    const idlePrompt = compatibleHook(state, source, {
      hook_event_name: 'Notification',
      notification_type: 'idle_prompt'
    })
    expect(agentMainAgentVerdict(idlePrompt.payload)).toBe(verdict)
    admit(state, idlePrompt)

    const sessionEnd = compatibleHook(state, source, {
      hook_event_name: 'SessionEnd',
      reason: 'prompt_input_exit'
    })
    expect(agentMainAgentVerdict(sessionEnd.payload)).toBe(verdict)
  }
)

it('clears the StopFailure verdict when codebuddy ends the session for /clear or /branch', () => {
  const state = createHookListenerState()
  admit(state, compatibleHook(state, 'codebuddy', { hook_event_name: 'StopFailure' }))

  const cleared = compatibleHook(state, 'codebuddy', {
    hook_event_name: 'SessionEnd',
    reason: 'clear'
  })
  expect(agentMainAgentVerdict(cleared.payload)).toBeNull()
})
