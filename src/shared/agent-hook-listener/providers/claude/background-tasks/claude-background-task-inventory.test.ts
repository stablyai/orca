import { expect, it } from 'vitest'
import { createHookListenerState } from '../../../listener-state'
import { normalizeClaudeEvent } from '../claude-events'

it("finishes a turn that leaves only Claude's ambient artifact sockets running", () => {
  const stopWith = (description: string) => {
    const state = createHookListenerState()
    const send = (payload: Record<string, unknown>) =>
      normalizeClaudeEvent(state, payload.hook_event_name, '', 'pane', payload)
    send({ hook_event_name: 'UserPromptSubmit', prompt: 'publish it' })
    return send({
      hook_event_name: 'Stop',
      background_tasks: [{ id: 'w1', type: 'monitor', status: 'running', description }]
    })
  }

  // Captured from Claude Code 2.1.332: its hook rows drop the ambient flag on monitor_ws tasks.
  for (const description of [
    'live updates for artifact https://claude.ai/artifact/abc (watch requested)',
    'presence on artifact https://claude.ai/artifact/abc'
  ]) {
    expect(stopWith(description)).toMatchObject({ state: 'done' })
  }
  expect(stopWith('Watch deploy events')).toMatchObject({
    state: 'working',
    workingMode: 'monitoring'
  })
})

it('retires Qwen Code subagents its untyped Stop inventory lists as ended', () => {
  const state = createHookListenerState()
  const send = (payload: Record<string, unknown>) =>
    normalizeClaudeEvent(state, payload.hook_event_name, '', 'pane', payload)
  const ids = ['cancelled', 'completed', 'failed', 'paused', 'running'].map(
    (status) => `general-purpose-call_${status}`
  )
  // Qwen Code 0.31.0 rows have no `type`; `paused` marks an agent interrupted before a resume.
  const stopWith = (statuses: string[]) =>
    send({
      hook_event_name: 'Stop',
      background_tasks: ids.map((id, index) => ({
        id,
        status: statuses[index],
        agent_type: 'general-purpose',
        started_at: '2026-12-24T15:00:00.000Z',
        description: 'Sleep and report'
      }))
    })
  send({ hook_event_name: 'UserPromptSubmit', prompt: 'spawn agents' })
  for (const agent_id of ids) {
    send({ hook_event_name: 'SubagentStart', agent_id, agent_type: 'general-purpose' })
  }

  const running = stopWith(['cancelled', 'completed', 'failed', 'paused', 'running'])
  expect(running?.state).toBe('working')
  expect(running?.subagents?.map(({ id }) => id)).toEqual(['general-purpose-call_running'])

  const ended = stopWith(['cancelled', 'completed', 'failed', 'paused', 'cancelled'])
  expect(ended?.state).toBe('done')
  expect(ended?.subagents ?? []).toEqual([])
})

it('keeps a Qwen Code pane working from its running inventory until the closing Stop', () => {
  // The 69-character id is over the roster's cap, so only the inventory can hold the pane.
  for (const id of ['general-purpose-call_running', `general-purpose-call_${'0'.repeat(48)}`]) {
    const state = createHookListenerState()
    const send = (payload: Record<string, unknown>) =>
      normalizeClaudeEvent(state, payload.hook_event_name, '', 'pane', payload)
    const stopWith = (status: string) =>
      send({
        hook_event_name: 'Stop',
        background_tasks: [{ id, status, agent_type: 'general-purpose' }]
      })
    const child = { agent_id: id, agent_type: 'general-purpose' }
    send({ hook_event_name: 'UserPromptSubmit', prompt: 'spawn an agent' })
    send({ hook_event_name: 'SubagentStart', ...child })

    expect(stopWith('running')?.state).toBe('working')
    // Qwen still owes the lead a turn with the subagent's result.
    expect(send({ hook_event_name: 'SubagentStop', ...child })?.state).toBe('working')
    expect(stopWith('completed')?.state).toBe('done')
  }
})
