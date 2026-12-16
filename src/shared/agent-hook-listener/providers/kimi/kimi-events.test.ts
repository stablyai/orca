import { expect, it } from 'vitest'
import { agentMainAgentVerdict } from '../../../agent-status/lifecycle/agent-main-agent-verdict'
import { createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'

// Kimi fires StopFailure when a turn ends on an error.
it('marks a Kimi turn that ends with StopFailure as failed, and Stop as not failed', () => {
  const verdictFor = (eventName: string) => {
    const row = normalizeHookPayload(
      createHookListenerState(),
      'kimi',
      {
        paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
        env: 'env-1',
        payload: JSON.stringify({ hook_event_name: eventName, session_id: 's1' })
      },
      'env-1'
    )
    expect(row?.payload.state).toBe('done')
    return agentMainAgentVerdict(row!.payload)
  }

  expect(verdictFor('StopFailure')).toBe('failure')
  expect(verdictFor('Stop')).toBeNull()
})

it('forwards the approval card on a Kimi PermissionRequest', () => {
  const row = normalizeHookPayload(
    createHookListenerState(),
    'kimi',
    {
      paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
      env: 'env-1',
      payload: JSON.stringify({
        hook_event_name: 'PermissionRequest',
        session_id: 's1',
        tool_name: 'Shell',
        tool_input: { command: 'git status' }
      })
    },
    'env-1'
  )

  expect(row?.payload.interactivePrompt).toBe(
    '{"approval":{"tool":"Shell","summary":"git status"}}'
  )
})
