import { expect, it } from 'vitest'
import { createHookListenerState } from '../../listener-state'
import { reduceHostTurnEnd } from '../../state/agent-hook-turn-end-timing'
import { normalizeKiroEvent } from './kiro-events'

it('does not leave the last tool output on a Stop that carries no reply', () => {
  const state = createHookListenerState()
  const send = (eventName: string, payload: Record<string, unknown> = {}) =>
    normalizeKiroEvent(state, eventName, '', 'pane', { hook_event_name: eventName, ...payload })
  const runTool = () =>
    send('PostToolUse', { tool_name: 'shell', tool_input: {}, tool_response: 'Output: foo' })

  send('UserPromptSubmit', { prompt: 'list files' })
  expect(runTool()).toMatchObject({ lastAssistantMessage: 'Output: foo' })
  // Kiro 3's Stop sends only session_id, hook_event_name and cwd.
  const v3Stop = send('Stop', { session_id: 's1', cwd: '/repo' })
  expect(v3Stop).toMatchObject({ state: 'done' })
  expect(v3Stop?.lastAssistantMessage).toBeUndefined()

  send('UserPromptSubmit', { prompt: 'again' })
  runTool()
  expect(send('Stop', { assistant_response: 'Here are the files.' })).toMatchObject({
    state: 'done',
    lastAssistantMessage: 'Here are the files.'
  })
  // A later bare Stop keeps the real reply.
  expect(send('Stop')).toMatchObject({ lastAssistantMessage: 'Here are the files.' })
})

it('ends a Kiro V3 turn on its PascalCase Stop', () => {
  const state = createHookListenerState()
  const event = (hookEventName: string) => ({
    paneKey: 'pane',
    connectionId: null,
    source: 'kiro' as const,
    hookEventName,
    payload: normalizeKiroEvent(state, hookEventName, '', 'pane', {})!
  })
  const opened = event('UserPromptSubmit')
  const { hostTurn } = reduceHostTurnEnd(undefined, opened, 1000, true)

  expect(reduceHostTurnEnd({ ...opened, hostTurn }, event('Stop'), 2000, true)).toMatchObject({
    turnEndedAt: 2000,
    turnEndDisposition: 'identified'
  })
})
