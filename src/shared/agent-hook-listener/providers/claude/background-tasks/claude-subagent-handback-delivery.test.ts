import { expect, it } from 'vitest'
import { createHookListenerState } from '../../../listener-state'
import { normalizeClaudeEvent } from '../claude-events'

const AGENT = 'a7d9cfc56e30af072'
const RUNNING = [{ id: AGENT, type: 'subagent', status: 'running', agent_type: 'general-purpose' }]
/** The hook prompt Claude Code 2.1.356 and 2.1.358 send in auto mode, report shortened. */
const HANDBACK = `<agent-message from="${AGENT}">\n[Subagent hand-back] The text below is the final report of a subagent this session delegated to. The report follows:\n  pong\n</agent-message>`

function createPane() {
  const state = createHookListenerState()
  return (hook_event_name: string, fields: Record<string, unknown> = {}) =>
    normalizeClaudeEvent(state, hook_event_name, '', 'pane', {
      session_id: '00000000-0000-4000-8000-000000000000',
      hook_event_name,
      ...fields
    })
}

// Captured order; the child's own PostToolUse trails its SubagentStop.
it('is done when the lead has answered a hand-back, and again after the agent is resumed', () => {
  const send = createPane()
  const agentRunAnswered = () => {
    send('Stop', { background_tasks: RUNNING })
    send('PreToolUse', { agent_id: AGENT, tool_name: 'SubagentHandback' })
    send('SubagentStop', { agent_id: AGENT, background_tasks: RUNNING })
    send('PostToolUse', { agent_id: AGENT, tool_name: 'SubagentHandback' })
    send('UserPromptSubmit', { prompt: HANDBACK })
    return send('Stop', { background_tasks: [] })
  }
  send('UserPromptSubmit', { prompt: 'launch it' })
  send('SubagentStart', { agent_id: AGENT })
  send('PostToolUse', { tool_name: 'Agent', tool_response: { isAsync: true, agentId: AGENT } })
  const first = agentRunAnswered()
  expect(first?.state).toBe('done')
  expect(first?.claudeTaskWakeupPending).toBeUndefined()

  send('UserPromptSubmit', { prompt: 'resume it' })
  send('SubagentStart', { agent_id: AGENT })
  expect(agentRunAnswered()?.state).toBe('done')
})

it('still waits for an agent whose message to the lead is not its final report', () => {
  const send = createPane()
  send('UserPromptSubmit', { prompt: 'launch it' })
  send('SubagentStart', { agent_id: AGENT })
  send('PostToolUse', { tool_name: 'Agent', tool_response: { isAsync: true, agentId: AGENT } })
  send('Stop', { background_tasks: RUNNING })
  send('SubagentStop', { agent_id: AGENT, background_tasks: RUNNING })
  send('UserPromptSubmit', { prompt: `<agent-message from="${AGENT}">\nhalfway</agent-message>` })
  expect(send('Stop', { background_tasks: [] })).toMatchObject({
    state: 'working',
    claudeTaskWakeupPending: 'notification'
  })
})
