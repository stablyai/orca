import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentHookEventPayload } from '../../../listener-event'
import { createHookListenerState } from '../../../listener-state'
import { normalizeClaudeEvent } from '../claude-events'
import { ClaudeHelperKillPoller } from './claude-helper-kill-poller'
import { seedClaudeSubagentRosterFromSnapshots } from '../lifecycle/claude-roster-state'

const SESSION = '00000000-0000-4000-8000-000000000000'
const AGENT = 'a4bc50c955982de36'
const OTHER_AGENT = 'b5cd61d066093ef47'
let dir: string | undefined

afterEach(() => {
  vi.useRealTimers()
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** Shape captured from Claude Code 2.1.332 and 2.1.337: a background agent that stops at its
 *  `maxTurns` limit fires no SubagentStop; the lead transcript only enqueues its notification. */
function maxTurnsNotification(timestamp: string): string {
  return `${JSON.stringify({
    type: 'queue-operation',
    operation: 'enqueue',
    timestamp,
    sessionId: SESSION,
    content: `<task-notification>\n<task-id>${AGENT}</task-id>\n<tool-use-id>toolu_01</tool-use-id>\n<status>completed</status>\n<summary>Agent "Run limited agent" stopped at its 20-turn limit (partial result; SendMessage to task-id to continue)</summary>\n<result>NOTE: this agent stopped at its 20-turn limit before finishing.</result>\n</task-notification>`
  })}\n`
}

function taskNotification(timestamp: string, taskId: string, status?: string): string {
  const statusLine = status ? `<status>${status}</status>\n` : ''
  return `${JSON.stringify({
    type: 'queue-operation',
    operation: 'enqueue',
    timestamp,
    sessionId: SESSION,
    content: `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>toolu_01</tool-use-id>\n${statusLine}<summary>Agent "Sleep" finished</summary>\n</task-notification>`
  })}\n`
}

function createHarness() {
  dir = mkdtempSync(join(tmpdir(), 'orca-claude-helper-'))
  const transcriptPath = join(dir, `${SESSION}.jsonl`)
  writeFileSync(transcriptPath, '')
  const state = createHookListenerState()
  const published: AgentHookEventPayload[] = []
  let row: AgentHookEventPayload | undefined
  const poller = new ClaudeHelperKillPoller(state, {
    current: () => row,
    publish: (event) => published.push(event),
    listening: () => true
  })
  vi.useFakeTimers({ toFake: ['Date'] })
  const send = (at: string, payload: Record<string, unknown>) => {
    vi.setSystemTime(new Date(at))
    const status = normalizeClaudeEvent(state, payload.hook_event_name, '', 'pane', {
      session_id: SESSION,
      ...payload
    })
    if (status) {
      const next: AgentHookEventPayload = {
        paneKey: 'pane',
        connectionId: null,
        payload: status,
        providerSession: { key: 'session_id', id: SESSION, transcriptPath }
      }
      row = next
      poller.schedule(next)
    }
  }
  const working = () =>
    [...(state.claudeSubagentRosterByPaneKey.get('pane') ?? [])]
      .filter(([, tracked]) => tracked.state === 'working')
      .map(([id]) => id)
  return { transcriptPath, state, published, poller, send, working }
}

it('retires a turn-limited background agent from its lead notification, not an earlier run', async () => {
  const { transcriptPath, published, poller, send, working } = createHarness()
  send('2026-12-07T10:19:05.000Z', { hook_event_name: 'UserPromptSubmit', prompt: 'launch it' })
  send('2026-12-07T10:19:06.000Z', { hook_event_name: 'SubagentStart', agent_id: AGENT })
  send('2026-12-07T10:19:07.000Z', {
    hook_event_name: 'Stop',
    background_tasks: [{ id: AGENT, type: 'subagent', status: 'running', agent_type: 'limited' }]
  })
  appendFileSync(transcriptPath, maxTurnsNotification('2026-12-07T10:19:08.000Z'))
  // SendMessage revived the agent before the first stop was read; that stop is from an earlier run.
  send('2026-12-07T10:19:10.000Z', { hook_event_name: 'SubagentStart', agent_id: AGENT })
  await poller.poll('pane')
  expect(working()).toEqual([AGENT])

  appendFileSync(transcriptPath, maxTurnsNotification('2026-12-07T10:19:12.000Z'))
  await poller.poll('pane')
  expect(working()).toEqual([])
  expect(published).toHaveLength(1)
  expect(published[0]).toMatchObject({ hookEventName: 'SubagentStop', toolAgentId: AGENT })
  expect(published[0].payload.subagents).toBeUndefined()
  poller.clearAll()
})

it('keeps a restored agent working when a restart replays its earlier turn-limit stop', async () => {
  const { transcriptPath, state, published, poller, send, working } = createHarness()
  // The agent stopped at its limit and was resumed while Orca was closed, so its SubagentStart was lost.
  seedClaudeSubagentRosterFromSnapshots(state, 'pane', [
    { id: AGENT, state: 'working', startedAt: Date.parse('2026-12-07T10:19:06.000Z') }
  ])
  appendFileSync(transcriptPath, maxTurnsNotification('2026-12-07T10:19:08.000Z'))
  send('2026-12-07T10:20:00.000Z', {
    hook_event_name: 'PreToolUse',
    agent_id: AGENT,
    tool_name: 'Read',
    tool_input: {}
  })
  await poller.poll('pane')
  expect(working()).toEqual([AGENT])
  expect(published).toHaveLength(0)
  poller.clearAll()
})

it('settles an owed task notification from an enqueued transcript notice after a peer hand-back Stop', async () => {
  const { transcriptPath, state, published, poller, send } = createHarness()
  send('2026-12-07T10:19:05.000Z', { hook_event_name: 'UserPromptSubmit', prompt: 'launch it' })
  send('2026-12-07T10:19:05.500Z', {
    hook_event_name: 'PostToolUse',
    tool_name: 'Agent',
    tool_response: { isAsync: true, agentId: AGENT }
  })
  send('2026-12-07T10:19:06.000Z', { hook_event_name: 'SubagentStart', agent_id: AGENT })
  send('2026-12-07T10:19:07.000Z', {
    hook_event_name: 'Stop',
    background_tasks: [
      { id: AGENT, type: 'subagent', status: 'running', agent_type: 'general-purpose' }
    ]
  })
  send('2026-12-07T10:19:07.500Z', { hook_event_name: 'SubagentStop', agent_id: AGENT })
  send('2026-12-07T10:19:08.000Z', { hook_event_name: 'Stop', background_tasks: [] })

  await poller.poll('pane')
  expect(published).toHaveLength(0)
  const owed = state.claudeLaunchedBackgroundTasksByPaneKey.get('pane')?.get(AGENT)
  expect(owed?.notificationOwedAt).toBeDefined()
  expect(owed?.notificationDelivered).toBeUndefined()

  appendFileSync(transcriptPath, taskNotification('2026-12-07T10:19:09.000Z', AGENT, 'completed'))
  await poller.poll('pane')

  const settled = state.claudeLaunchedBackgroundTasksByPaneKey.get('pane')?.get(AGENT)
  expect(settled?.notificationOwedAt).toBeUndefined()
  expect(settled?.notificationDelivered).toBe(true)
  expect(published).toHaveLength(1)
  expect(published[0].hookEventName).toBe('SubagentStop')
  expect(published[0].payload.state).toBe('done')
  expect(published[0]).not.toHaveProperty('toolAgentId')
  poller.clearAll()
})

it('ignores an enqueued transcript notice for an unknown task id', async () => {
  const { transcriptPath, state, published, poller, send } = createHarness()
  send('2026-12-07T10:19:05.000Z', { hook_event_name: 'UserPromptSubmit', prompt: 'launch it' })
  send('2026-12-07T10:19:05.500Z', {
    hook_event_name: 'PostToolUse',
    tool_name: 'Agent',
    tool_response: { isAsync: true, agentId: AGENT }
  })
  send('2026-12-07T10:19:06.000Z', { hook_event_name: 'SubagentStart', agent_id: AGENT })
  send('2026-12-07T10:19:07.000Z', {
    hook_event_name: 'Stop',
    background_tasks: [
      { id: AGENT, type: 'subagent', status: 'running', agent_type: 'general-purpose' }
    ]
  })
  send('2026-12-07T10:19:07.500Z', { hook_event_name: 'SubagentStop', agent_id: AGENT })
  send('2026-12-07T10:19:08.000Z', { hook_event_name: 'Stop', background_tasks: [] })

  appendFileSync(
    transcriptPath,
    taskNotification('2026-12-07T10:19:09.000Z', OTHER_AGENT, 'completed')
  )
  await poller.poll('pane')

  const task = state.claudeLaunchedBackgroundTasksByPaneKey.get('pane')?.get(AGENT)
  expect(task?.notificationOwedAt).toBeDefined()
  expect(task?.notificationDelivered).toBeUndefined()
  expect(state.claudeLaunchedBackgroundTasksByPaneKey.get('pane')?.get(OTHER_AGENT)).toBeUndefined()
  expect(published).toHaveLength(0)
  poller.clearAll()
})
