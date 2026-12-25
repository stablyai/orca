import { expect, it } from 'vitest'
import { createHookListenerState } from '../../../listener-state'
import { normalizeClaudeEvent } from '../claude-events'
import { buildClaudeCachedLeadStatusPayload } from '../lifecycle/claude-lifecycle-events'
import { readClaudeBackgroundAgentTasks } from './claude-background-task-inventory'
import { retireEndedClaudeShells } from './claude-ended-shell-notices'

it.each([
  ['timer', { session_crons: [{ id: 'timer' }] }],
  ['subagent', { background_tasks: [{ id: 'child', type: 'subagent', status: 'running' }] }],
  [
    'ci',
    {
      background_tasks: [
        { id: 'watch', type: 'shell', status: 'running', command: 'gh run watch 2' }
      ]
    }
  ],
  [
    'background',
    {
      background_tasks: [
        { id: 'shell', type: 'shell', status: 'running', description: 'gh run watch 2' }
      ]
    }
  ]
])('names a held turn from %s evidence, and retires it at wakeup', (reason, evidence) => {
  const state = createHookListenerState()
  const send = (event: string, payload: Record<string, unknown> = {}) =>
    normalizeClaudeEvent(state, event, '', 'pane', payload)

  expect(send('UserPromptSubmit', evidence)?.passiveWaitReason).toBeUndefined()
  expect(send('Stop', evidence)).toMatchObject({ state: 'working', passiveWaitReason: reason })

  const waiting = send('PreToolUse', {
    tool_name: 'AskUserQuestion',
    tool_use_id: 'toolu_question',
    tool_input: 'Continue?'
  })
  expect(waiting?.state).toBe('waiting')
  expect(waiting?.passiveWaitReason).toBeUndefined()
  expect(
    send('PostToolUse', { tool_name: 'AskUserQuestion', tool_use_id: 'toolu_question' })
  ).toMatchObject({
    state: 'working',
    passiveWaitReason: undefined
  })
  expect(send('UserPromptSubmit')?.passiveWaitReason).toBeUndefined()
  const done = send('Stop', {
    session_crons: [],
    background_tasks: [],
    last_assistant_message: 'I will check CI when the timer fires.'
  })
  expect(done?.state).toBe('done')
  expect(done?.passiveWaitReason).toBeUndefined()
})

it('names only the shells still running after one ends without a hook', () => {
  const state = createHookListenerState()
  const shell = (id: string, command: string) => ({ id, type: 'shell', status: 'running', command })
  normalizeClaudeEvent(state, 'UserPromptSubmit', '', 'pane', {})
  const held = normalizeClaudeEvent(state, 'Stop', '', 'pane', {
    background_tasks: [shell('nap', 'sleep 60'), shell('watch', 'gh run watch 2')]
  })
  expect(held).toMatchObject({ state: 'working', passiveWaitReason: 'ci' })

  const retire = (id: string) => {
    expect(retireEndedClaudeShells(state, 'pane', new Map([[id, 'killed']]))).toBe(true)
    return buildClaudeCachedLeadStatusPayload(state, undefined, 'pane', {})
  }
  expect(retire('watch')).toMatchObject({ state: 'working', passiveWaitReason: 'timer' })
  const settled = retire('nap')
  expect(settled?.state).toBe('done')
  expect(settled?.passiveWaitReason).toBeUndefined()
})

it.each<[string, 'timer' | undefined]>([
  ['sleep 5', 'timer'],
  ['sleep .5', 'timer'],
  ['sleep 5.', 'timer'],
  ['/bin/sleep 1m 30s', 'timer'],
  ['sleep', undefined],
  ['sleep .', undefined],
  ['sleep 5 make', undefined],
  ['sleep 1m --version', undefined],
  ['sleep 5 && make', undefined]
])('reads `%s` as a wait for %s', (command, waitReason) => {
  const { runningNonAgentTasks } = readClaudeBackgroundAgentTasks({
    background_tasks: [{ id: 's', type: 'shell', status: 'running', command }]
  })
  expect(runningNonAgentTasks).toHaveLength(1)
  expect(runningNonAgentTasks[0].waitReason).toBe(waitReason)
})
