import { describe, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { createClaudeJournalTranslator } from '../structured/journal/claude-structured-journal-translation'
import type { ClaudeBackgroundTaskRow } from './claude-background-task-row-lifecycle'

const CALL = 'toolu_background'
const TASK = 'bm5w1s2mv'

function harness(
  tool: { name: string; input: Record<string, unknown> },
  keptBackgroundTasks: ClaudeBackgroundTaskRow[] = []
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
    backgroundTasks: keptBackgroundTasks
  })
  let uuid = 0
  const frame = (message: Record<string, unknown>, startsTurn?: true) =>
    journal.handle({
      type: 'message',
      sessionId: 'orca',
      observedAt: 1_000 + uuid,
      message: {
        session_id: 'claude-session',
        parent_tool_use_id: null,
        uuid: `frame-${++uuid}`,
        ...message
      },
      ...(startsTurn ? { startsTurn } : {})
    })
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
  return { states, frame }
}

describe('Claude background task rows', () => {
  it.each([
    ['Monitor', [], { command: 'tail -F build.log', description: 'Watch the build' }],
    ['Bash', ['done'], { command: 'make', run_in_background: true }]
  ])('a %s announced before its tool result leaves rows %j', (name, rows, input) => {
    const { states, frame } = harness({ name, input })
    frame({
      type: 'system',
      subtype: 'task_notification',
      task_id: TASK,
      tool_use_id: CALL,
      status: 'completed'
    })
    expect([...states.values()]).toEqual(rows)
  })

  it('settles a Monitor row an earlier app left working when the replay reaches its call', () => {
    const { states, frame } = harness(
      { name: 'Monitor', input: { command: 'tail -F build.log' } },
      [
        {
          block: {
            type: 'background-task',
            taskId: TASK,
            kind: 'command',
            label: 'Watch the build',
            parentToolUseId: CALL,
            state: 'working',
            startedAt: 500
          },
          lastSerialized: null,
          toolUseId: CALL,
          terminalNotificationReceived: false,
          generation: 1
        }
      ]
    )
    frame({
      type: 'system',
      subtype: 'task_notification',
      task_id: TASK,
      tool_use_id: CALL,
      status: 'completed'
    })
    expect([...states.values()]).toEqual(['done'])
  })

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
})
