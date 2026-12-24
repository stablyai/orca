import { expect, it } from 'vitest'
import { agentMainAgentVerdict } from '../../../agent-status/lifecycle/agent-main-agent-verdict'
import {
  admitLegacyAgentStatus,
  createHookListenerState,
  type HookListenerState
} from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'

function copilotHook(state: HookListenerState, payload: Record<string, unknown>) {
  return normalizeHookPayload(
    state,
    'copilot',
    { paneKey: PANE_KEY, env: 'env-1', payload: JSON.stringify(payload) },
    'env-1'
  )
}

function errorOccurred(recoverable: boolean) {
  return {
    hook_event_name: 'ErrorOccurred',
    error: { message: 'Model request failed', name: 'APIError' },
    recoverable
  }
}

it('marks a Copilot turn that ends on a non-recoverable error as failed and keeps a recoverable one working', () => {
  const rowFor = (recoverable: boolean) =>
    copilotHook(createHookListenerState(), errorOccurred(recoverable))!.payload

  const failed = rowFor(false)
  expect(failed.state).toBe('done')
  expect(agentMainAgentVerdict(failed)).toBe('failure')

  const recovering = rowFor(true)
  expect(recovering.state).toBe('working')
  expect(agentMainAgentVerdict(recovering)).toBeNull()
})

it('keeps the failure verdict when Copilot ends the session after a non-recoverable error', () => {
  const state = createHookListenerState()
  admitLegacyAgentStatus(state, 'main-status-update', copilotHook(state, errorOccurred(false))!, {
    kind: 'current-producer',
    servingReadiness: { servingReady: true }
  })

  const sessionEnd = copilotHook(state, { hook_event_name: 'SessionEnd', reason: 'error' })

  expect(sessionEnd?.payload.state).toBe('done')
  expect(agentMainAgentVerdict(sessionEnd!.payload)).toBe('failure')
})

it('keeps interrupted when Copilot ends the session after a cancelled turn', () => {
  const state = createHookListenerState()
  const stopped = copilotHook(state, { hook_event_name: 'Stop' })!
  admitLegacyAgentStatus(
    state,
    'main-status-update',
    { ...stopped, payload: { ...stopped.payload, interrupted: true } },
    { kind: 'current-producer', servingReadiness: { servingReady: true } }
  )

  const sessionEnd = copilotHook(state, { hook_event_name: 'SessionEnd', reason: 'user_exit' })

  expect(sessionEnd?.payload.state).toBe('done')
  expect(sessionEnd?.payload.interrupted).toBe(true)
  expect(agentMainAgentVerdict(sessionEnd!.payload)).toBe('cancellation')
})

it('replaces prior tool output when ErrorOccurred carries an object error payload', () => {
  const state = createHookListenerState()
  copilotHook(state, {
    hook_event_name: 'PostToolUse',
    tool_name: 'bash',
    tool_result: { textResultForLlm: 'tests passed' }
  })

  const failed = copilotHook(state, errorOccurred(false))!.payload

  expect(failed.state).toBe('done')
  expect(agentMainAgentVerdict(failed)).toBe('failure')
  expect(failed.lastAssistantMessage).toBe('Model request failed')
  expect(failed.lastAssistantMessageIsToolOutput).toBe(true)
})

it('ends the pane’s turn on the lead’s Stop, not on a subagent’s that the lead still awaits', () => {
  const state = createHookListenerState()
  const child = { sessionId: 'child-1', agentId: 'child-1', parentAgentId: 'lead' }
  const send = (payload: Record<string, unknown>) =>
    copilotHook(state, { sessionId: 'lead', ...payload })?.payload

  send({ hook_event_name: 'UserPromptSubmit', prompt: 'lead work' })
  expect(
    send({ hook_event_name: 'UserPromptSubmit', prompt: 'child work', ...child })
  ).toBeUndefined()
  expect(send({ hook_event_name: 'Stop', ...child })).toBeUndefined()
  expect(send({ hook_event_name: 'Stop' })).toMatchObject({ state: 'done', prompt: 'lead work' })

  // A background subagent that outlives the lead's turn has nobody else to settle the row.
  expect(send({ hook_event_name: 'PreToolUse', tool_name: 'bash', ...child })?.state).toBe(
    'working'
  )
  expect(send({ hook_event_name: 'Stop', ...child })?.state).toBe('done')

  // Nor does one whose lead failed, which Copilot reports without a Stop.
  send({ hook_event_name: 'UserPromptSubmit', prompt: 'more' })
  send({ hook_event_name: 'ErrorOccurred', recoverable: true })
  expect(send({ hook_event_name: 'Stop', ...child })?.state).toBe('done')
})
