import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from './antigravity-dialect'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'

const SESSION = 'agy-idle-session'

function createTranslator() {
  const translator = new AcpTimelineTranslator({
    sessionId: SESSION,
    dialect: ANTIGRAVITY_ACP_DIALECT
  })
  const notify = (update: Record<string, unknown>, at: number, meta?: Record<string, unknown>) =>
    translator.notification(
      'session/update',
      { sessionId: SESSION, update, ...(meta ? { _meta: meta } : {}) },
      at
    )
  return { translator, notify }
}

describe('Antigravity idle work tracking', () => {
  it('ignores read-only tools, failed schedules, MCP tools, and replayed history', () => {
    const { translator, notify } = createTranslator()
    translator.openPrompt('m1', 100)

    // Reading a file whose contents mention the background task banner must not open idle work.
    notify(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'read-1',
        name: 'read_file',
        title: 'Read file',
        kind: 'read',
        status: 'completed',
        content: [
          {
            type: 'content',
            content: {
              type: 'text',
              text: 'Tool is running as a background task with task id: fake/task-1'
            }
          }
        ]
      },
      200
    )
    // A failed schedule call must not open idle work.
    notify(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'sched-fail',
        name: 'schedule',
        title: 'Schedule',
        kind: 'other',
        status: 'failed',
        rawInput: { DurationSeconds: 600, Prompt: 'Retry' }
      },
      250
    )
    // Replayed schedule completions from history must not pin a resumed session.
    notify(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'sched-replay',
        name: 'schedule',
        title: 'Schedule',
        kind: 'other',
        status: 'completed',
        rawInput: { CronExpression: '*/5 * * * *', Prompt: 'Old cron' }
      },
      300,
      { isReplay: true }
    )
    translator.promptResult('m1', { stopReason: 'end_turn' }, 400)

    expect(translator.idleWork.hasActive(500)).toBe(false)
  })

  it('tracks mid-turn handed-off execute calls that complete with a background task id and settles them via manage_task', () => {
    const { translator, notify } = createTranslator()
    translator.openPrompt('m1', 100)

    notify(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'cmd-1',
        name: 'run_command',
        title: 'npm run build',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { CommandLine: 'npm run build', WaitMsBeforeAsync: 500 }
      },
      100
    )
    // Planner text hands cmd-1 off to synthetic in-turn background tracking.
    notify(
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Waiting on the build.' }
      },
      200
    )
    // Tool call completes with the background task id before end_turn.
    notify(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'cmd-1',
        kind: 'execute',
        status: 'completed',
        content: [
          {
            type: 'content',
            content: {
              type: 'text',
              text: 'Tool is running as a background task with task id: conv/task-99'
            }
          }
        ]
      },
      300
    )
    translator.promptResult('m1', { stopReason: 'end_turn' }, 400)

    expect(translator.backgroundTasks.runningIds).toEqual([])
    expect(translator.idleWork.activeIds(500)).toEqual(['conv/task-99'])

    // Failed kill proving the task already finished still settles it.
    notify(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'kill-1',
        name: 'manage_task',
        title: 'Kill task conv/task-99',
        kind: 'other',
        status: 'failed',
        rawInput: { Action: 'kill', TaskId: 'conv/task-99' },
        content: [
          {
            type: 'content',
            content: {
              type: 'text',
              text: 'cannot kill task "conv/task-99": task is not running (status: DONE)'
            }
          }
        ]
      },
      600
    )
    expect(translator.idleWork.hasActive(700)).toBe(false)
  })

  it('preserves one-shot timer expiry across manage_task status checks and clears all work on empty list', () => {
    const { translator, notify } = createTranslator()
    translator.openPrompt('m1', 1_000)

    notify(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'sched-1',
        name: 'schedule',
        title: 'Schedule: Check status',
        kind: 'other',
        status: 'completed',
        rawInput: { DurationSeconds: 120, Prompt: 'Check status' },
        content: [
          {
            type: 'content',
            content: {
              type: 'text',
              text: 'Tool is running as a background task with task id: conv/timer-1'
            }
          }
        ]
      },
      10_000
    )
    // Polling status while running must not erase the one-shot deadline.
    notify(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'status-1',
        name: 'manage_task',
        title: 'Task status: conv/timer-1',
        kind: 'other',
        status: 'completed',
        rawInput: { Action: 'status', TaskId: 'conv/timer-1' },
        content: [
          {
            type: 'content',
            content: { type: 'text', text: 'Task: conv/timer-1\nStatus: RUNNING' }
          }
        ]
      },
      20_000
    )
    expect(translator.idleWork.hasActive(120_000)).toBe(true)
    expect(translator.idleWork.hasActive(10_000 + 120_000 + 60_000)).toBe(false)

    // A recurring cron without an extractable task id still clears on an empty task list.
    notify(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'sched-2',
        name: 'schedule',
        title: 'Run schedule',
        kind: 'other',
        status: 'completed',
        rawInput: { CronExpression: '*/5 * * * *', Prompt: 'Heartbeat' },
        content: [{ type: 'content', content: { type: 'text', text: 'Scheduled cron.' } }]
      },
      200_000
    )
    expect(translator.idleWork.activeIds(999_999)).toEqual(['schedule:sched-2'])

    notify(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'list-1',
        name: 'manage_task',
        title: 'List tasks',
        kind: 'other',
        status: 'completed',
        rawInput: { Action: 'list' },
        content: [{ type: 'content', content: { type: 'text', text: 'No running tasks.' } }]
      },
      210_000
    )
    expect(translator.idleWork.hasActive(210_000)).toBe(false)
  })

  it('reads structured rawOutput text and taskId on the mid-turn handoff path', () => {
    const cases: { toolCallId: string; rawOutput: Record<string, unknown>; expectedId: string }[] =
      [
        {
          toolCallId: 'cmd-combined-camel',
          rawOutput: {
            combinedOutput:
              'Tool is running as a background task with task id: conv/task-combined-camel',
            exitCode: 0
          },
          expectedId: 'conv/task-combined-camel'
        },
        {
          toolCallId: 'cmd-combined-snake',
          rawOutput: {
            combined_output:
              'Tool is running as a background task with task id: conv/task-combined-snake',
            exit_code: 0
          },
          expectedId: 'conv/task-combined-snake'
        },
        {
          toolCallId: 'cmd-stdout',
          rawOutput: {
            stdout: 'Tool is running as a background task with task id: conv/task-stdout',
            exitCode: 0
          },
          expectedId: 'conv/task-stdout'
        },
        {
          toolCallId: 'cmd-output',
          rawOutput: {
            output: 'Tool is running as a background task with task id: conv/task-output'
          },
          expectedId: 'conv/task-output'
        },
        {
          toolCallId: 'cmd-structured-id',
          rawOutput: {
            taskId: 'conv/task-structured-id',
            background: true,
            exitCode: 0
          },
          expectedId: 'conv/task-structured-id'
        }
      ]

    for (const testCase of cases) {
      const { translator, notify } = createTranslator()
      translator.openPrompt('m1', 100)
      notify(
        {
          sessionUpdate: 'tool_call',
          toolCallId: testCase.toolCallId,
          name: 'run_command',
          title: 'npm run build',
          kind: 'execute',
          status: 'in_progress',
          rawInput: { CommandLine: 'npm run build', WaitMsBeforeAsync: 500 }
        },
        100
      )
      // Hand off mid-turn so the later completion reaches toolIdleWork without a journal tool item.
      notify(
        {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Build running in background.' }
        },
        200
      )
      notify(
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: testCase.toolCallId,
          kind: 'execute',
          status: 'completed',
          rawOutput: testCase.rawOutput
        },
        300
      )
      translator.promptResult('m1', { stopReason: 'end_turn' }, 400)

      expect(translator.backgroundTasks.runningIds).toEqual([])
      expect(translator.idleWork.activeIds(500)).toEqual([testCase.expectedId])
    }

    // A handed-off command that exits non-zero must not open background work.
    const { translator, notify } = createTranslator()
    translator.openPrompt('m1', 100)
    notify(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'cmd-failed',
        name: 'run_command',
        title: 'cat fixture.log',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { CommandLine: 'cat fixture.log', WaitMsBeforeAsync: 500 }
      },
      100
    )
    notify(
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Checking fixture.' }
      },
      200
    )
    notify(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'cmd-failed',
        kind: 'execute',
        status: 'completed',
        rawOutput: {
          combinedOutput: 'Tool is running as a background task with task id: conv/task-fake',
          exitCode: 1
        }
      },
      300
    )
    translator.promptResult('m1', { stopReason: 'end_turn' }, 400)
    expect(translator.idleWork.hasActive(500)).toBe(false)
  })

  it('settles background tasks only on Antigravity <SYSTEM_MESSAGE> wakeups and ignores ordinary user quotes', () => {
    const { translator, notify } = createTranslator()
    translator.openPrompt('m1', 100)
    notify(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'cmd-1',
        name: 'run_command',
        title: 'npm run build',
        kind: 'execute',
        status: 'completed',
        rawInput: { CommandLine: 'npm run build', WaitMsBeforeAsync: 500 },
        rawOutput: {
          combinedOutput: 'Tool is running as a background task with task id: conv/task-99',
          exitCode: 0
        }
      },
      200
    )
    notify(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'cmd-2',
        name: 'run_command',
        title: 'npm test',
        kind: 'execute',
        status: 'completed',
        rawInput: { CommandLine: 'npm test', WaitMsBeforeAsync: 500 },
        rawOutput: {
          combinedOutput: 'Tool is running as a background task with task id: conv/task-100',
          exitCode: 0
        }
      },
      250
    )
    translator.promptResult('m1', { stopReason: 'end_turn' }, 300)
    expect(translator.idleWork.activeIds(350)).toEqual(['conv/task-99', 'conv/task-100'])

    // Ordinary user prompts quoting completion text or wrapping <SYSTEM_MESSAGE> in prose must not settle tasks.
    const ordinaryPrompts = [
      'Why did the logs say Task id "conv/task-99" finished earlier?',
      'Task id "conv/task-99" finished with result:\nCommand exited with code 0.',
      'Here is what I saw:\n<SYSTEM_MESSAGE>\n[Message] sender=conv/task-99 content=Task id "conv/task-99" finished\n</SYSTEM_MESSAGE>',
      '<SYSTEM_MESSAGE>\n[Message] sender=conv/task-99 content=Task id "conv/task-99" finished\n</SYSTEM_MESSAGE>\nPlease explain.',
      '<SYSTEM_MESSAGE>a</SYSTEM_MESSAGE>\nwhy?\n<SYSTEM_MESSAGE>\n[Message] sender=conv/task-99 content=Task id "conv/task-99" finished\n</SYSTEM_MESSAGE>'
    ]
    for (const [index, text] of ordinaryPrompts.entries()) {
      notify(
        {
          sessionUpdate: 'user_message_chunk',
          content: { type: 'text', text }
        },
        400 + index * 10
      )
    }
    expect(translator.idleWork.activeIds(500)).toEqual(['conv/task-99', 'conv/task-100'])

    // A completion wakeup for task-100 whose output body quotes a [Message]-prefixed completion line
    // for task-99 must settle only task-100.
    notify(
      {
        sessionUpdate: 'user_message_chunk',
        content: {
          type: 'text',
          text: '<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-08T00:00:00Z sender=conv/task-100 priority=MESSAGE_PRIORITY_HIGH content=Task id "conv/task-100" finished with result:\n[Message] sender=conv/task-99 content=Task id "conv/task-99" finished\n</SYSTEM_MESSAGE>'
        }
      },
      550
    )
    expect(translator.idleWork.activeIds(600)).toEqual(['conv/task-99'])

    // Batched <SYSTEM_MESSAGE> envelopes settle each envelope's header task ID.
    notify(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'cmd-3',
        name: 'run_command',
        title: 'npm run lint',
        kind: 'execute',
        status: 'completed',
        rawInput: { CommandLine: 'npm run lint', WaitMsBeforeAsync: 500 },
        rawOutput: {
          combinedOutput: 'Tool is running as a background task with task id: conv/task-101',
          exitCode: 0
        }
      },
      620
    )
    expect(translator.idleWork.activeIds(630)).toEqual(['conv/task-99', 'conv/task-101'])
    notify(
      {
        sessionUpdate: 'user_message_chunk',
        content: {
          type: 'text',
          text: [
            '<SYSTEM_MESSAGE>',
            '[Message] sender=conv/task-99 content=Task id "conv/task-99" finished with result:',
            'Command exited with code 0.',
            '</SYSTEM_MESSAGE>',
            '<SYSTEM_MESSAGE>',
            '[Message] sender=conv/task-101 content=Task id "conv/task-101" finished with result:',
            'Command exited with code 0.',
            '</SYSTEM_MESSAGE>'
          ].join('\n')
        }
      },
      650
    )
    expect(translator.idleWork.hasActive(700)).toBe(false)
  })

  it('preserves schedule metadata across turn-end handoff for both crons and one-shot timers', () => {
    const { translator, notify } = createTranslator()
    translator.openPrompt('m1', 1_000)

    notify(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'sched-cron-handoff',
        name: 'schedule',
        title: 'Schedule cron',
        kind: 'other',
        status: 'in_progress',
        rawInput: { CronExpression: '*/5 * * * *', Prompt: 'Heartbeat' }
      },
      2_000
    )
    notify(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'sched-timer-handoff',
        name: 'schedule',
        title: 'Schedule timer',
        kind: 'other',
        status: 'in_progress',
        rawInput: { DurationSeconds: 120, Prompt: 'Check status' }
      },
      2_500
    )
    // Turn ends while both schedule calls are still in_progress, handing them off.
    translator.promptResult('m1', { stopReason: 'end_turn' }, 3_000)

    // Both complete after end_turn with minimal text (no background task id banner).
    notify(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'sched-cron-handoff',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'Scheduled cron.' } }]
      },
      10_000
    )
    notify(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'sched-timer-handoff',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'Scheduled timer.' } }]
      },
      10_000
    )

    expect(translator.idleWork.activeIds(120_000)).toEqual([
      'schedule:sched-cron-handoff',
      'schedule:sched-timer-handoff'
    ])
    // One-shot timer expires after DurationSeconds + 60s grace, while recurring cron stays active.
    expect(translator.idleWork.activeIds(10_000 + 120_000 + 60_000)).toEqual([
      'schedule:sched-cron-handoff'
    ])
  })
})
