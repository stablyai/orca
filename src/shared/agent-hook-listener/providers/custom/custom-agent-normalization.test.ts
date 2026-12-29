import { describe, expect, it } from 'vitest'
import { createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
import { upsertBoundedAgentHookStatus } from '../../state/agent-hook-status-cache'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'

function openPane() {
  const state = createHookListenerState()
  const send = (source: 'custom' | 'claude', fields: object, launchToken?: string) => {
    const row = normalizeHookPayload(
      state,
      source,
      { paneKey: PANE_KEY, env: 'env-1', launchToken, payload: JSON.stringify(fields) },
      'env-1'
    )
    if (row) {
      upsertBoundedAgentHookStatus(state, row)
    }
    return row
  }
  return { state, send }
}

describe('custom agent reports', () => {
  it('leave the pane launch token alone when their id is rejected', () => {
    const { state, send } = openPane()
    state.lastLaunchTokenByPaneKey.set(PANE_KEY, 'real-launch')
    const row = send(
      'custom',
      { hook_event_name: 'UserPromptSubmit', custom_agent_id: 'claude' },
      'other-launch'
    )
    expect(row).toBeNull()
    expect(state.lastLaunchTokenByPaneKey.get(PANE_KEY)).toBe('real-launch')
  })

  it('do not inherit the previous agent prompt when another identity reports in the pane', () => {
    const { send } = openPane()
    send('custom', {
      hook_event_name: 'UserPromptSubmit',
      custom_agent_id: 'agent-a',
      prompt: 'agent a prompt'
    })
    send('custom', { hook_event_name: 'Stop', custom_agent_id: 'agent-a' })
    const row = send('custom', { hook_event_name: 'PermissionRequest', custom_agent_id: 'agent-b' })
    expect(row?.payload.agentType).toBe('agent-b')
    expect(row?.payload.prompt).toBe('')
  })

  it('do not keep the previous agent prompt when the new identity reports a harness-injected prompt', () => {
    const { send } = openPane()
    send('custom', {
      hook_event_name: 'UserPromptSubmit',
      custom_agent_id: 'agent-a',
      prompt: 'agent a prompt'
    })
    send('custom', { hook_event_name: 'Stop', custom_agent_id: 'agent-a' })
    const row = send('custom', {
      hook_event_name: 'PermissionRequest',
      custom_agent_id: 'agent-b',
      prompt: '<bash-input>ls</bash-input>'
    })
    expect(row?.payload.agentType).toBe('agent-b')
    expect(row?.payload.prompt).toBe('')
  })
})
