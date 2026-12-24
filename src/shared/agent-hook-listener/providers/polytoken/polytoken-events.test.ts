import { expect, it } from 'vitest'
import { reduceHostTurnEnd } from '../../state/agent-hook-turn-end-timing'
import { upsertBoundedAgentHookStatus } from '../../state/agent-hook-status-cache'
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
  expect(post('post_tool_use_failure', { message: 'failed' })?.payload).toMatchObject({
    prompt: 'read me',
    state: 'working',
    lastAssistantMessage: 'failed',
    lastAssistantMessageIsToolOutput: true
  })
  const stop = post('stop', { prompt_id: 'turn-1' })
  expect(stop?.payload).toMatchObject({ state: 'done', prompt: 'read me' })
  if (!stop) {
    throw new Error('Missing stop')
  }
  upsertBoundedAgentHookStatus(state, stop)
  expect(post('post_tool_use', { prompt_id: 'turn-1' })).toBeNull()
  const next = post('pre_user_prompt', { prompt_id: 'turn-2', prompt: 'again' })
  expect(next?.nativeTurnKey).toBe('turn-2')
  if (!next) {
    throw new Error('Missing next prompt')
  }
  const { hostTurn } = reduceHostTurnEnd(stop, next, 100, true)
  upsertBoundedAgentHookStatus(state, { ...next, nativeTurnKey: undefined, hostTurn })
  expect(post('post_tool_use', { prompt_id: 'turn-2' })?.payload.state).toBe('working')
  expect(post('post_tool_use', { prompt_id: 'turn-2', session_id: 'previous' })).toBeNull()
  expect(post('post_tool_use_failure', { call_id: 'old', error: 'stale' })).toBeNull()
  expect(post('post_tool_use_failure', { prompt_id: 'turn-1', error: 'stale' })).toBeNull()
  expect(post('post_model_turn')).toBeNull()
  const opener = post('pre_user_prompt', { prompt: 'no id' })
  if (!opener) {
    throw new Error('Missing opener')
  }
  upsertBoundedAgentHookStatus(state, opener)
  expect(post('post_tool_use_failure', { prompt_id: 'turn-2', error: 'late' })).toBeNull()
  const question = post('pre_tool_use', { tool_name: 'ask_user_question', call_id: 'call-3' })
  if (!question) {
    throw new Error('Missing question')
  }
  upsertBoundedAgentHookStatus(state, question)
  const failure = {
    prompt_id: 'turn-3',
    call_id: 'call-3',
    tool_name: 'ask_user_question',
    failure: { kind: 'execution', error_message: 'question failed' }
  }
  expect(post('post_tool_use_failure', { ...failure, call_id: 'old' })).toBeNull()
  expect(post('post_tool_use_failure', { ...failure, session_id: 'another' })).toBeNull()
  expect(post('post_tool_use_failure', failure)?.payload).toMatchObject({
    state: 'working',
    lastAssistantMessage: 'question failed'
  })
  const earlier = { prompt_id: 'turn-4', call_id: 'read', tool_name: 'file_read' }
  post('pre_user_prompt', { prompt_id: 'turn-4', prompt: 'check' })
  post('pre_tool_use', earlier)
  const active = post('pre_tool_use', {
    prompt_id: 'turn-4',
    call_id: 'ask',
    tool_name: 'ask_user_question'
  })
  if (!active) {
    throw new Error('Missing active question')
  }
  upsertBoundedAgentHookStatus(state, active)
  expect(
    post('post_tool_use_failure', { ...earlier, failure: { error_message: 'read failed' } })
  ).toBeNull()
  expect(post('post_tool_use', earlier)).toBeNull()
  expect(state.lastStatusByPaneKey.get(active.paneKey)?.payload.state).toBe('waiting')
  expect(post('post_tool_use', { prompt_id: 'turn-4', call_id: 'ask' })?.payload).toMatchObject({
    state: 'working',
    lastAssistantMessage: 'read failed',
    lastAssistantMessageIsToolOutput: true
  })
})
