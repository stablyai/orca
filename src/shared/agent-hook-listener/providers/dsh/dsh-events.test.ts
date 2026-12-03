import { describe, expect, it } from 'vitest'
import {
  admitLegacyAgentStatus,
  createHookListenerState,
  type HookListenerState
} from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
import type { AgentHookEventPayload } from '../../listener-event'

const LEAD_ID = 'lead-session-1'
const CHILD_ID = 'child-session-1'

function dshHook(sessionId: string, event: string, extra: Record<string, unknown> = {}) {
  return {
    paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
    env: 'test-env',
    payload: {
      hook_event_name: event,
      session_id: sessionId,
      ...extra
    }
  }
}

function sendDsh(
  state: HookListenerState,
  envelope: Record<string, unknown>
): AgentHookEventPayload | null {
  const normalized = normalizeHookPayload(state, 'dsh', envelope, 'test-env')
  if (normalized) {
    admitLegacyAgentStatus(state, 'main-status-update', normalized, {
      kind: 'current-producer',
      servingReadiness: { servingReady: true }
    })
  }
  return normalized
}

describe('normalizeDshEvent background subagent lifecycle', () => {
  it('keeps the lead pane working with mainAgent.state=done while a background child runs, then settles to done on SubagentStop while preserving lead session identity', () => {
    const state = createHookListenerState()

    const prompt = sendDsh(state, dshHook(LEAD_ID, 'UserPromptSubmit', { prompt: 'delegate work' }))
    expect(prompt?.payload.state).toBe('working')
    expect(prompt?.providerSession?.id).toBe(LEAD_ID)

    // SubagentStart registers the background child without changing pane state.
    expect(sendDsh(state, dshHook(LEAD_ID, 'SubagentStart', { agent_id: CHILD_ID }))).toBeNull()

    // Child's own hooks are suppressed.
    expect(sendDsh(state, dshHook(CHILD_ID, 'PreToolUse', { tool_name: 'bash' }))).toBeNull()
    expect(sendDsh(state, dshHook(CHILD_ID, 'Stop'))).toBeNull()

    // Lead ends its turn while the background child is still running: pane stays working.
    const leadStop = sendDsh(state, dshHook(LEAD_ID, 'Stop'))
    expect(leadStop?.payload.state).toBe('working')
    expect(leadStop?.payload.mainAgent?.state).toBe('done')
    expect(leadStop?.providerSession?.id).toBe(LEAD_ID)

    // Child continues working after lead Stop without flipping pane state.
    expect(sendDsh(state, dshHook(CHILD_ID, 'PostToolUse', { tool_name: 'bash' }))).toBeNull()

    // Last active child finishes: pane settles to done while preserving lead's session id and prompt.
    const childDone = sendDsh(state, dshHook(CHILD_ID, 'SubagentStop', { agent_id: CHILD_ID }))
    expect(childDone?.payload.state).toBe('done')
    expect(childDone?.payload.prompt).toBe('delegate work')
    expect(childDone?.providerSession?.id).toBe(LEAD_ID)

    // Delayed hook from the already-finished child stays suppressed.
    expect(sendDsh(state, dshHook(CHILD_ID, 'PostToolUse', { tool_name: 'read' }))).toBeNull()
  })
})
