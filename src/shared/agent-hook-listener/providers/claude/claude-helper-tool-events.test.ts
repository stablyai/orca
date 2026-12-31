import { expect, it } from 'vitest'
import { createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
import { normalizeClaudeEvent } from './claude-events'

const REAL_AGENT = 'a89b41394dcd804b3'
const PANE = 'tab-1:11111111-1111-4111-8111-111111111111'
const SUMMARY_HELPER = 'a5bdef686e5dc3779'
const TOOL = { tool_name: 'Bash', tool_input: { command: 'sleep 120' } }

/** Ids and event order captured from Claude Code 2.1.280: the helper sends one untyped PreToolUse and never ends. */
it('lists only real children when a Claude progress-summary helper calls a tool', () => {
  const state = createHookListenerState()
  const send = (hook_event_name: string, fields: Record<string, unknown> = {}) =>
    normalizeClaudeEvent(state, hook_event_name, '', 'pane', { hook_event_name, ...fields })
  const listed = (status: ReturnType<typeof send>) => status?.subagents?.map(({ id }) => id)

  expect(send('PreToolUse', { agent_id: SUMMARY_HELPER, ...TOOL })).toBeNull()

  send('UserPromptSubmit', { prompt: 'run a background agent' })
  // No SubagentStart: a restarted listener first sees a real child through its typed tool event.
  expect(
    listed(send('PreToolUse', { agent_id: REAL_AGENT, agent_type: 'general-purpose', ...TOOL }))
  ).toEqual([REAL_AGENT])
  expect(listed(send('PreToolUse', { agent_id: SUMMARY_HELPER, ...TOOL }))).toEqual([REAL_AGENT])
  expect(listed(send('PostToolUse', { agent_id: REAL_AGENT, ...TOOL }))).toEqual([REAL_AGENT])

  send('PostToolUse', {
    tool_name: 'Agent',
    tool_input: {},
    tool_response: { isAsync: true, agentId: 'a7c1' }
  })
  expect(listed(send('PreToolUse', { agent_id: 'a7c1', ...TOOL }))).toContain('a7c1')
})

it('lists an untyped Qwen Code child that sent no start event', () => {
  const state = createHookListenerState()
  const send = (hook_event_name: string, fields: Record<string, unknown> = {}) =>
    normalizeHookPayload(
      state,
      'qwen-code',
      { paneKey: PANE, payload: { hook_event_name, session_id: 'qwen-session', ...fields } },
      'production'
    )?.payload
  const child = { agent_id: 'rev@team', ...TOOL }
  const working = { state: 'working', subagents: [{ id: 'rev@team', state: 'working' }] }

  expect(send('PreToolUse', child)).toMatchObject(working)
  send('UserPromptSubmit', { prompt: 'review with a team' })
  send('Stop', { background_tasks: [] })
  expect(send('PostToolUse', child)).toMatchObject(working)
  expect(send('PreToolUse', child)).toMatchObject(working)
})
