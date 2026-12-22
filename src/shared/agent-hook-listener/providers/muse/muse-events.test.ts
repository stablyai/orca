import { expect, it } from 'vitest'
import { agentMainAgentVerdict } from '../../../agent-status/lifecycle/agent-main-agent-verdict'
import { createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'

it('publishes a failure verdict on an unheld StopFailure', () => {
  const row = normalizeHookPayload(
    createHookListenerState(),
    'muse',
    {
      paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
      env: 'env-1',
      payload: JSON.stringify({ hook_event_name: 'StopFailure', session_id: 's1' })
    },
    'env-1'
  )
  expect(row?.payload.state).toBe('done')
  expect(row && agentMainAgentVerdict(row.payload)).toBe('failure')
})

it('reports the active effort from a PreLLMCall provider option', () => {
  const row = normalizeHookPayload(
    createHookListenerState(),
    'muse',
    {
      paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
      env: 'env-1',
      payload: JSON.stringify({
        hook_event_name: 'PreLLMCall',
        session_id: 's1',
        turn_id: 't1',
        model: 'muse-spark-1.3',
        options: { 'meta.reasoning.effort': 'low' }
      })
    },
    'env-1'
  )
  expect(row?.payload.state).toBe('working')
  expect(row?.providerSession).toMatchObject({ id: 's1', effort: 'low' })
})
