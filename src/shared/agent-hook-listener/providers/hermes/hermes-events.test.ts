import { describe, expect, it } from 'vitest'

import { createHookListenerState } from '../../listener-state'
import { isNewTurnEvent } from '../../provider-event-routing'
import { normalizeHermesEvent } from './hermes-events'

describe('normalizeHermesEvent session boundaries', () => {
  it('treats on_session_reset as a new-turn session boundary that clears prior turn caches', () => {
    const state = createHookListenerState()

    expect(isNewTurnEvent('hermes', 'on_session_reset')).toBe(true)

    normalizeHermesEvent(state, 'pre_llm_call', 'Fix the login bug', 'pane-1', {
      session_id: 'session-1',
      platform: 'cli'
    })
    normalizeHermesEvent(state, 'pre_tool_call', '', 'pane-1', {
      session_id: 'session-1',
      tool_name: 'terminal',
      args: { command: 'pnpm test' }
    })
    normalizeHermesEvent(state, 'post_llm_call', '', 'pane-1', {
      session_id: 'session-1',
      platform: 'cli',
      assistant_response: 'Fixed the login bug.'
    })

    const reset = normalizeHermesEvent(state, 'on_session_reset', '', 'pane-1', {
      session_id: 'session-2',
      platform: 'cli'
    })

    expect(reset).toMatchObject({
      state: 'done',
      agentType: 'hermes',
      prompt: '',
      sessionBoundary: true
    })
    expect(reset?.toolName).toBeUndefined()
    expect(reset?.toolInput).toBeUndefined()
    expect(reset?.lastAssistantMessage).toBeUndefined()
  })

  it('does not mark post_llm_call as a session boundary', () => {
    const state = createHookListenerState()

    normalizeHermesEvent(state, 'pre_llm_call', 'Explain hooks', 'pane-1', {
      session_id: 'session-1',
      platform: 'cli'
    })
    const done = normalizeHermesEvent(state, 'post_llm_call', '', 'pane-1', {
      session_id: 'session-1',
      platform: 'cli',
      assistant_response: 'Done.'
    })

    expect(done).toMatchObject({
      state: 'done',
      agentType: 'hermes',
      prompt: 'Explain hooks',
      lastAssistantMessage: 'Done.'
    })
    expect(done?.sessionBoundary).toBeUndefined()
  })

  it('ignores child subagent on_session_reset events', () => {
    const state = createHookListenerState()

    normalizeHermesEvent(state, 'pre_llm_call', 'Run parent task', 'pane-1', {
      session_id: 'root-1',
      platform: 'cli'
    })

    expect(
      normalizeHermesEvent(state, 'on_session_reset', '', 'pane-1', {
        session_id: 'child-1',
        platform: 'subagent'
      })
    ).toBeNull()
  })
})
