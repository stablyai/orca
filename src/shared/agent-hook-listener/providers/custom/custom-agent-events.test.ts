import { describe, expect, it } from 'vitest'
import { createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'

function customHook(agentId: unknown, event: string) {
  return {
    paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
    env: 'test-env',
    payload: { hook_event_name: event, agent_id: agentId }
  }
}

function normalize(agentId: unknown, event: string) {
  return normalizeHookPayload(
    createHookListenerState(),
    'custom',
    customHook(agentId, event),
    'test-env'
  )
}

describe('custom agent hook', () => {
  it('reports lifecycle states under the self-declared agent id', () => {
    expect(normalize('my-agent', 'UserPromptSubmit')?.payload).toMatchObject({
      state: 'working',
      agentType: 'my-agent'
    })
    expect(normalize('my-agent', 'PermissionRequest')?.payload).toMatchObject({
      state: 'waiting',
      agentType: 'my-agent'
    })
    expect(normalize('my-agent', 'Stop')?.payload).toMatchObject({
      state: 'done',
      agentType: 'my-agent'
    })
  })

  it('rejects ids that would impersonate a built-in agent or break the label', () => {
    for (const id of [
      'claude',
      'codex',
      'unknown',
      'My-Agent',
      'a'.repeat(33),
      'my-agent\nclaude',
      '',
      42
    ]) {
      expect(normalize(id, 'UserPromptSubmit')).toBeNull()
    }
  })
})
