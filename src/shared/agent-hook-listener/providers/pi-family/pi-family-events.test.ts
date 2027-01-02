import { describe, expect, it } from 'vitest'
import { createHookListenerState } from '../../listener-state'
import { normalizePiCompatibleEvent } from './pi-family-events'

describe('normalizePiCompatibleEvent', () => {
  it('drops cached OMP prompt, tool, and last reply on a session boundary', () => {
    const state = createHookListenerState()
    const paneKey = 'tab:omp-clear'

    normalizePiCompatibleEvent(state, 'omp', 'agent_start', 'Fix the login flow', paneKey, {})
    normalizePiCompatibleEvent(state, 'omp', 'tool_execution_start', '', paneKey, {
      tool_name: 'bash',
      tool_input: { command: 'pnpm test' }
    })
    normalizePiCompatibleEvent(state, 'omp', 'message_end', '', paneKey, {
      role: 'assistant',
      text: 'Login flow fixed.'
    })

    const cleared = normalizePiCompatibleEvent(state, 'omp', 'agent_end', '', paneKey, {
      session_boundary: true
    })

    expect(cleared).toMatchObject({
      state: 'done',
      agentType: 'omp',
      prompt: '',
      sessionBoundary: true
    })
    expect(cleared?.toolName).toBeUndefined()
    expect(cleared?.toolInput).toBeUndefined()
    expect(cleared?.lastAssistantMessage).toBeUndefined()

    const afterClear = normalizePiCompatibleEvent(state, 'omp', 'agent_end', '', paneKey, {})
    expect(afterClear?.prompt).toBe('')
    expect(afterClear?.toolName).toBeUndefined()
    expect(afterClear?.toolInput).toBeUndefined()
    expect(afterClear?.lastAssistantMessage).toBeUndefined()
  })

  it('keeps the cached prompt on a Pi session boundary', () => {
    const state = createHookListenerState()
    const paneKey = 'tab:pi-switch'

    normalizePiCompatibleEvent(state, 'pi', 'agent_start', 'Keep previous Pi prompt', paneKey, {})

    const boundary = normalizePiCompatibleEvent(state, 'pi', 'agent_end', '', paneKey, {
      session_boundary: true
    })

    expect(boundary).toMatchObject({
      state: 'done',
      agentType: 'pi',
      prompt: 'Keep previous Pi prompt',
      sessionBoundary: true
    })
  })
})
