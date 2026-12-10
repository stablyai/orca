import { describe, expect, it } from 'vitest'
import {
  admitLegacyAgentStatus,
  createHookListenerState,
  type HookListenerState
} from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'

const PANE = 'tab-1:22222222-2222-4222-8222-222222222222'

function zenHook(event: string, extra: Record<string, unknown> = {}) {
  return {
    paneKey: PANE,
    env: 'test-env',
    payload: { hook_event_name: event, cwd: '/work', ...extra }
  }
}

function send(state: HookListenerState, event: string, extra: Record<string, unknown> = {}) {
  const normalized = normalizeHookPayload(state, 'zen', zenHook(event, extra), 'test-env')
  if (normalized) {
    admitLegacyAgentStatus(state, 'main-status-update', normalized, {
      kind: 'current-producer',
      servingReadiness: { servingReady: true }
    })
  }
  return normalized
}

describe('normalizeZenEvent', () => {
  it('keeps an idle SessionStart out of the row and clears the previous turn', () => {
    const state = createHookListenerState()

    expect(send(state, 'SessionStart')).toBeNull()
  })

  it('opens a working row carrying the prompt the user submitted', () => {
    const state = createHookListenerState()

    const row = send(state, 'UserPromptSubmit', { prompt: 'fix the parser' })

    expect(row?.payload.agentType).toBe('zen')
    expect(row?.payload.state).toBe('working')
    expect(row?.payload.prompt).toBe('fix the parser')
  })

  it('names the running tool from the bridge payload', () => {
    const state = createHookListenerState()

    send(state, 'UserPromptSubmit', { prompt: 'run it' })
    const row = send(state, 'PreToolUse', {
      tool_name: 'bash',
      tool_input: { command: 'sleep 12' }
    })

    expect(row?.payload.state).toBe('working')
    expect(row?.payload.toolName).toBe('bash')
    expect(row?.payload.toolInput).toBe('sleep 12')
  })

  it('ends the turn with the assistant text the bridge forwarded', () => {
    const state = createHookListenerState()

    send(state, 'UserPromptSubmit', { prompt: 'say hi' })
    const row = send(state, 'Stop', { last_assistant_message: 'hi' })

    expect(row?.payload.state).toBe('done')
    expect(row?.payload.lastAssistantMessage).toBe('hi')
  })
})
