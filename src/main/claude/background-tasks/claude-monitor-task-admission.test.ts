import { describe, expect, it } from 'vitest'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { ClaudeChildWorkDecoder } from '../child-work/claude-child-work-decoder'
import { createClaudeJournalTranslator } from '../structured/journal/claude-structured-journal-translation'
import type { ClaudeBackgroundTaskRow } from './claude-background-task-row-lifecycle'

const CALL = 'toolu_background'
const TASK = 'bm5w1s2mv'

function harness(
  tool: { name: string; input: Record<string, unknown> },
  keptBackgroundTasks: ClaudeBackgroundTaskRow[] = [],
  openTaskIds?: ReadonlySet<string>
) {
  const states = new Map<string, unknown>()
  const journal = createClaudeJournalTranslator({
    sink: {
      appendItem: (identity, body) => {
        const key = agentJournalItemKey(identity)
        for (const block of body.kind === 'message' ? body.blocks : []) {
          if (block.type === 'background-task') {
            states.set(key, block.state)
          }
        }
      },
      appendTombstone: () => {},
      publish: () => {}
    }
  })
  journal.adoptKept({
    turn: null,
    tools: [],
    subagentLaunches: new Map(),
    backgroundTasks: keptBackgroundTasks,
    openTaskIds
  })
  const childWork = new ClaudeChildWorkDecoder(journal.taskInvocations)
  let uuid = 0
  const frame = (fields: Record<string, unknown>, startsTurn?: true) => {
    const message = {
      session_id: 'claude-session',
      parent_tool_use_id: null,
      uuid: `frame-${++uuid}`,
      ...fields
    }
    childWork.observe(message)
    journal.handle({
      type: 'message',
      sessionId: 'orca',
      observedAt: 1_000 + uuid,
      message,
      ...(startsTurn ? { startsTurn } : {})
    })
  }
  frame({ type: 'system', subtype: 'init' })
  frame(
    { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'start it' }] } },
    true
  )
  frame({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', id: CALL, ...tool }]
    }
  })
  // Claude announces both as local_bash tasks before the tool result returns the task id.
  frame({
    type: 'system',
    subtype: 'task_started',
    task_id: TASK,
    tool_use_id: CALL,
    task_type: 'local_bash',
    description: 'Background work',
    is_backgrounded: true
  })
  frame({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: CALL, content: 'Started' }]
    },
    tool_use_result: { taskId: TASK }
  })
  return { states, frame, live: childWork.live }
}

describe('Claude background task rows', () => {
  it('drops a late historical Monitor notification after a later Bash task reuses its taskId', () => {
    const { states, frame } = harness({
      name: 'Monitor',
      input: { command: 'tail -F build.log', description: 'Watch the build' }
    })
    // Monitor finishes (marks invocation ended, leaves no row).
    frame({
      type: 'system',
      subtype: 'task_notification',
      task_id: TASK,
      tool_use_id: CALL,
      status: 'completed'
    })
    expect([...states.values()]).toEqual([])

    // Later non-Monitor Bash task reuses the same taskId and opens a row.
    const bashCall = 'toolu_bash_reused'
    frame({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: bashCall,
            name: 'Bash',
            input: { command: 'make', run_in_background: true }
          }
        ]
      }
    })
    frame({
      type: 'system',
      subtype: 'task_started',
      task_id: TASK,
      tool_use_id: bashCall,
      task_type: 'local_bash',
      description: 'Reused task',
      is_backgrounded: true
    })
    expect([...states.values()]).toEqual(['working'])

    // A late/replayed task_notification for the historical Monitor alias must not write a Monitor row.
    frame({
      type: 'system',
      subtype: 'task_notification',
      task_id: TASK,
      tool_use_id: CALL,
      status: 'failed'
    })
    expect([...states.values()]).toEqual(['working'])
  })

  it('settles a command whose ending was lost, and never one that may still run', () => {
    const saved = (taskId: string, kind: 'command' | 'workflow'): ClaudeBackgroundTaskRow => ({
      block: { type: 'background-task', taskId, kind, label: taskId, state: 'working' },
      lastSerialized: null,
      terminalNotificationReceived: false,
      generation: 1
    })
    const { states, frame, live } = harness(
      { name: 'Bash', input: { command: 'make', run_in_background: true } },
      [saved('lost', 'command'), saved('open', 'command'), saved('flow', 'workflow')],
      new Set(['open'])
    )
    const row = (id: string) =>
      states.get(
        agentJournalItemKey({
          provider: 'orca',
          clientMessageId: `claude-background-task:${id}`
        })
      )
    // Only the saved command that the last app's list no longer had was written.
    expect([row('lost'), row('open'), row('flow')]).toEqual(['unverifiable', undefined, undefined])

    const list = (...ids: string[]) =>
      frame({
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: ids.map((task_id) => ({ task_id, task_type: 'local_bash' }))
      })
    // A list that never had the command may be older than its start.
    list()
    expect([row(TASK), live.has(TASK)]).toEqual(['working', true])
    list(TASK)
    list()
    expect([row(TASK), live.has(TASK)]).toEqual(['unverifiable', false])

    frame({
      type: 'system',
      subtype: 'task_updated',
      task_id: TASK,
      patch: { status: 'killed' }
    })
    frame({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'lost',
      status: 'completed'
    })
    expect([row(TASK), row('lost')]).toEqual(['idle', 'done'])

    // Older Claude versions send the shorter list before the ending; only the ending may wake
    // the finished subagent that started the command.
    const system = (subtype: string, fields: Record<string, unknown>) =>
      frame({ type: 'system', subtype, ...fields })
    system('task_started', { task_id: 'agent', tool_use_id: 'spawn', task_type: 'local_agent' })
    system('task_notification', { task_id: 'agent', tool_use_id: 'spawn', status: 'completed' })
    const endAfterList = (task_id: string, patchStatus: string, status: string) => {
      system('task_started', { task_id, task_type: 'local_bash', parent_task_id: 'agent' })
      list(task_id)
      list()
      expect([live.has(task_id), live.has('agent')]).toEqual([false, false])
      system('task_updated', { task_id, patch: { status: patchStatus } })
      system('task_notification', { task_id, status })
      return live.has('agent')
    }
    expect(endAfterList('stopped', 'killed', 'stopped')).toBe(false)
    expect(endAfterList('finished', 'completed', 'completed')).toBe(true)
  })
})
