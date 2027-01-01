import { describe, expect, it } from 'vitest'

import { createHookListenerState } from '../../listener-state'
import { isNewTurnEvent } from '../../provider-event-routing'
import { normalizeKiroEvent } from './kiro-events'

describe('normalizeKiroEvent session boundaries', () => {
  it('marks agentSpawn as a sessionBoundary and clears prior turn caches', () => {
    const state = createHookListenerState()

    expect(isNewTurnEvent('kiro', 'agentSpawn')).toBe(true)

    normalizeKiroEvent(state, 'userPromptSubmit', 'Refactor auth', 'pane-1', {})
    normalizeKiroEvent(state, 'preToolUse', '', 'pane-1', {
      tool_name: 'Bash',
      tool_input: { command: 'pnpm test' }
    })
    normalizeKiroEvent(state, 'stop', '', 'pane-1', {
      assistant_response: 'Refactored auth.'
    })

    const spawn = normalizeKiroEvent(state, 'agentSpawn', '', 'pane-1', {})

    expect(spawn).toMatchObject({
      state: 'done',
      agentType: 'kiro',
      prompt: '',
      sessionBoundary: true
    })
    expect(spawn?.toolName).toBeUndefined()
    expect(spawn?.toolInput).toBeUndefined()
    expect(spawn?.lastAssistantMessage).toBeUndefined()
  })

  it.each([
    ['stop', { assistant_response: 'All tests pass.' }, 'All tests pass.'],
    ['Stop', { assistant_response: 'Done.' }, 'Done.'],
    ['SessionEnd', {}, undefined]
  ])('does not mark %s as a sessionBoundary', (eventName, hookPayload, expectedReply) => {
    const state = createHookListenerState()

    normalizeKiroEvent(state, 'UserPromptSubmit', 'Run checks', 'pane-1', {})
    const result = normalizeKiroEvent(state, eventName, '', 'pane-1', hookPayload)

    expect(result).toMatchObject({
      state: 'done',
      agentType: 'kiro',
      prompt: 'Run checks'
    })
    expect(result?.lastAssistantMessage).toBe(expectedReply)
    expect(result?.sessionBoundary).toBeUndefined()
  })
})
