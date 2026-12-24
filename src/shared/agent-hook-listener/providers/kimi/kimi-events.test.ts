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

it('takes the turn end and reply from the lead’s Kimi Stop, not from a subagent’s', () => {
  const stop = (transcriptPath: string, responseText: string) =>
    normalizeHookPayload(
      createHookListenerState(),
      'kimi',
      {
        paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
        env: 'env-1',
        payload: JSON.stringify({
          hook_event_name: 'Stop',
          session_id: 's1',
          transcript_path: transcriptPath,
          response_text: responseText
        })
      },
      'env-1'
    )?.payload

  expect(stop('/home/u/.kimi/sessions/s1/agents/agent-0/wire.jsonl', 'child')).toBeUndefined()
  expect(stop('C:\\u\\.kimi\\sessions\\s1\\agents\\agent-0\\wire.jsonl', 'child')).toBeUndefined()
  expect(stop('/home/u/.kimi/sessions/s1/agents/main/wire.jsonl', 'All done.')).toMatchObject({
    state: 'done',
    lastAssistantMessage: 'All done.'
  })
})
