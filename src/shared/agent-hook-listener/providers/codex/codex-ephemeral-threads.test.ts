import { expect, it } from 'vitest'
import { createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
import { upsertBoundedAgentHookStatus } from '../../state/agent-hook-status-cache'

it('keeps a resumed Codex session when a recap arrives before the rollout', () => {
  const state = createHookListenerState()
  const paneKey = 'tab-1:11111111-1111-4111-8111-111111111111'
  function post(session_id: string, hook_event_name: string, fields = {}) {
    const payload = { session_id, hook_event_name, transcript_path: null, ...fields }
    const row = normalizeHookPayload(
      state,
      'codex',
      { paneKey, env: 'production', payload },
      'production'
    )
    if (row) {
      upsertBoundedAgentHookStatus(state, row)
    }
    return row
  }

  post('original', 'SessionStart', { source: 'resume' })
  const prompt =
    'Write a brief catch-up for a user returning to this task. Return JSON with summary and nullable next_action.\n\nConversation:\nReview the patch'
  const recap = [
    post('recap', 'SessionStart', { source: 'startup' }),
    post('recap', 'UserPromptSubmit', { prompt }),
    post('recap', 'Stop')
  ]
  expect(recap).toEqual([null, null, null])
  expect(state.lastStatusByPaneKey.get(paneKey)?.providerSession?.id).toBe('original')
})
