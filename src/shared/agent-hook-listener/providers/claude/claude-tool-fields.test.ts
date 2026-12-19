import { describe, expect, it } from 'vitest'
import { agentMainAgentVerdict } from '../../../agent-status/lifecycle/agent-main-agent-verdict'
import { createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'

describe('Claude StopFailure tool fields', () => {
  it('replaces stale PostToolUse output when Claude emits StopFailure', () => {
    const state = createHookListenerState()
    normalizeHookPayload(
      state,
      'claude',
      {
        paneKey: PANE_KEY,
        env: 'env-1',
        payload: JSON.stringify({
          hook_event_name: 'PostToolUse',
          tool_name: 'Bash',
          tool_response: 'tests passed'
        })
      },
      'env-1'
    )

    const failed = normalizeHookPayload(
      state,
      'claude',
      {
        paneKey: PANE_KEY,
        env: 'env-1',
        payload: JSON.stringify({
          hook_event_name: 'StopFailure',
          error: 'rate_limit',
          last_assistant_message: 'API Error: Rate limit reached'
        })
      },
      'env-1'
    )

    expect(failed?.payload.state).toBe('done')
    expect(failed ? agentMainAgentVerdict(failed.payload) : null).toBe('failure')
    expect(failed?.payload.lastAssistantMessage).toBe('API Error: Rate limit reached')
    expect(failed?.payload.lastAssistantMessageIsToolOutput).toBe(true)
  })
})
