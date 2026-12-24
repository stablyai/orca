import { expect, it } from 'vitest'
import { createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'

it('keeps idle identity separate and tracks a question through failure and completion', () => {
  const state = createHookListenerState()
  const post = (event: string, fields: Record<string, unknown> = {}) =>
    normalizeHookPayload(
      state,
      'polytoken',
      {
        paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
        env: 'test',
        payload: JSON.stringify({
          event,
          session_id: '0a78mj-stock',
          model_name: 'demo(t)',
          ...fields
        })
      },
      'test'
    )
  expect(post('session_start')).toMatchObject({
    providerSessionOnly: true,
    providerSession: { key: 'session_id', id: '0a78mj-stock' }
  })
  expect(post('pre_user_prompt', { prompt: 'read me' })?.payload).toMatchObject({
    state: 'working',
    model: 'demo(t)'
  })
  expect(
    post('pre_tool_use', { tool_name: 'ask_user_question', input: { question: 'Which?' } })?.payload
      .state
  ).toBe('waiting')
  expect(post('post_tool_use_failure', { error: 'failed' })?.payload).toMatchObject({
    state: 'working',
    lastAssistantMessage: 'failed',
    lastAssistantMessageIsToolOutput: true
  })
  expect(post('stop')?.payload).toMatchObject({ state: 'done', prompt: 'read me' })
  expect(post('post_model_turn')).toBeNull()
})
