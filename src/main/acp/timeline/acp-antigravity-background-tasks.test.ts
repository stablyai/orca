import { describe, expect, it } from 'vitest'
import { isBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import { AcpLiveChildWork } from '../journal/acp-live-child-work'
import { AcpTimelineTranslator } from './acp-timeline-translator'

const SESSION = 'agy-session-1'

function createHarness(dialect: AcpDialect = ANTIGRAVITY_ACP_DIALECT) {
  const translator = new AcpTimelineTranslator({ sessionId: SESSION, dialect })
  const childWork = new AcpLiveChildWork(
    () => ({ subagents: false, backgroundTasks: false }),
    (taskId) => translator.backgroundTasks.hidesFromChildWork(taskId)
  )
  const evidence: AgentChildWorkEvidence[] = []
  const apply = (events: ProviderTimelineEvent[], at: number) => {
    evidence.push(...childWork.subagents(translator.backgroundTasks.drainRemovals()))
    for (const event of events) {
      evidence.push(...childWork.tasks(event, at))
    }
    evidence.push(...childWork.subagents(translator.subagents.drainEvidence()))
    return events
  }
  const update = (body: Record<string, unknown>, at: number) =>
    apply(translator.notification('session/update', { sessionId: SESSION, update: body }, at), at)
  const blocks = (events: ProviderTimelineEvent[]) =>
    events.flatMap((event) =>
      event.type === 'item.update' && event.body.kind === 'message'
        ? event.body.blocks.filter(isBackgroundTaskBlock)
        : []
    )
  return { translator, childWork, evidence, apply, update, blocks }
}

describe('Antigravity in-turn background command handoff', () => {
  it('surfaces a backgrounded execute call mid-turn and settles both card and live dock on completion', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)

    const opened = h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_bg',
        name: 'run_command',
        kind: 'execute',
        status: 'in_progress',
        title: 'sleep 6 && echo BG_DONE_MARKER',
        rawInput: {
          CommandLine: 'sleep 6 && echo BG_DONE_MARKER',
          WaitMsBeforeAsync: 500
        }
      },
      100
    )
    expect(h.blocks(opened)).toEqual([])
    expect(h.evidence).toEqual([])

    const midTurn = h.update(
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Started in the background.' }
      },
      700
    )
    expect(midTurn).toContainEqual(
      expect.objectContaining({
        type: 'item.close',
        item: 'tool:call_bg',
        body: expect.objectContaining({ kind: 'tool-call', state: 'completed' })
      })
    )
    expect(h.blocks(midTurn)).toEqual([
      expect.objectContaining({
        type: 'background-task',
        taskId: 'call_bg',
        parentToolUseId: 'call_bg',
        kind: 'command',
        label: 'sleep 6 && echo BG_DONE_MARKER',
        state: 'working',
        startedAt: 100
      })
    ])
    expect(h.evidence).toEqual([
      {
        type: 'live',
        observedAt: 700,
        child: {
          handle: { idKind: 'task_id', id: 'acp-task:call_bg' },
          kind: 'command',
          residency: 'background',
          state: 'working',
          description: 'sleep 6 && echo BG_DONE_MARKER',
          stoppable: false
        }
      }
    ])

    const settled = h.update(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_bg',
        name: 'run_command',
        kind: 'execute',
        status: 'completed',
        rawOutput: {
          output: 'Command exited with code 0.\n\nCommand output:\nBG_DONE_MARKER\r\n',
          exit_code: 0
        },
        content: [
          {
            type: 'content',
            content: {
              type: 'text',
              text: 'Command exited with code 0.\n\nCommand output:\nBG_DONE_MARKER\r\n'
            }
          }
        ]
      },
      6_100
    )
    expect(h.blocks(settled)).toEqual([
      expect.objectContaining({
        taskId: 'call_bg',
        state: 'done',
        startedAt: 100,
        settledAt: 6_100,
        summary: 'Command exited with code 0.\n\nCommand output:\nBG_DONE_MARKER'
      })
    ])
    expect(h.evidence.at(-1)).toEqual({
      type: 'removed',
      observedAt: 6_100,
      handle: { idKind: 'task_id', id: 'acp-task:call_bg' }
    })

    h.apply(h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 6_500), 6_500)
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
    expect(h.childWork.restated(6_600)).toEqual([])
  })

  it('stops exactly one daemon per manage_task kill; other terminations stay failed', () => {
    // Wire frames from the reporter's `agy acp` 1.6.0 capture (#72911).
    const TERMINATED = 'Command was terminated by signal or canceled.\n\nCommand output:\nready\r\n'
    const REPORT = 'Command was terminated by signal or canceled.\n\nCommand output:\nready'
    const HOOKED =
      'A pre-tool hook changed the arguments of this tool call before it ran. Changed: CommandLine.\n\n'
    const daemon = (toolCallId: string) => ({
      sessionUpdate: 'tool_call',
      toolCallId,
      name: 'run_command',
      kind: 'execute',
      status: 'in_progress',
      title: 'echo ready && sleep 30',
      rawInput: { CommandLine: 'echo ready && sleep 30', IsDaemon: true, WaitMsBeforeAsync: 1500 }
    })
    const terminated = (toolCallId: string, text = TERMINATED) => ({
      sessionUpdate: 'tool_call_update',
      toolCallId,
      name: 'run_command',
      kind: 'execute',
      status: 'failed',
      rawOutput: { output: text, exit_code: -1 },
      content: [{ type: 'content', content: { type: 'text', text } }]
    })
    const started = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Up.' } }

    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    h.update(daemon('call_a'), 100)
    h.update(daemon('call_b'), 110)
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_fail',
        name: 'run_command',
        kind: 'execute',
        status: 'in_progress',
        title: 'sleep 60 && exit 1',
        rawInput: { CommandLine: 'sleep 60 && exit 1' }
      },
      120
    )
    h.update(started, 1_600)
    const kill = {
      toolCallId: 'call_kill',
      name: 'manage_task',
      kind: 'other',
      title: 'Run manage_task',
      rawInput: { Action: 'kill', TaskId: `${SESSION}/task-2` }
    }
    h.update({ ...kill, sessionUpdate: 'tool_call', status: 'in_progress' }, 61_000)
    h.update({ ...kill, sessionUpdate: 'tool_call_update', status: 'completed' }, 61_100)
    const failed = h.update(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_fail',
        kind: 'execute',
        status: 'completed',
        rawOutput: { exit_code: 1 },
        content: [{ type: 'content', content: { type: 'text', text: 'FAIL_MARKER' } }]
      },
      61_150
    )
    const stopped = h.update(terminated('call_a', HOOKED + TERMINATED), 61_200)
    const crashed = h.update(terminated('call_b'), 61_300)
    expect([...h.blocks(failed), ...h.blocks(stopped), ...h.blocks(crashed)]).toEqual([
      expect.objectContaining({ taskId: 'call_fail', state: 'blocked', error: 'FAIL_MARKER' }),
      expect.objectContaining({ taskId: 'call_a', state: 'idle', summary: HOOKED + REPORT }),
      expect.objectContaining({ taskId: 'call_b', state: 'blocked', error: REPORT })
    ])
    expect(h.blocks(stopped)[0].error).toBeUndefined()
    h.apply(h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 61_400), 61_400)

    // A user's cancel sends the same termination with no kill in its turn.
    h.translator.openPrompt('msg-2', 70_000)
    h.update(daemon('call_cancelled'), 70_100)
    h.update(started, 70_200)
    expect(h.blocks(h.update(terminated('call_cancelled'), 131_000))).toEqual([
      expect.objectContaining({ taskId: 'call_cancelled', state: 'blocked', error: REPORT })
    ])
  })

  it('settles in-turn tasks on cancel or prompt error and removes daemon tasks from live dock at end_turn', () => {
    // Cancelled turn settles in-turn task to idle and clears both dock and runningIds.
    const cancelled = createHarness()
    cancelled.translator.openPrompt('msg-1', 10)
    cancelled.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_cancel',
        title: 'sleep 60',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { CommandLine: 'sleep 60' }
      },
      100
    )
    cancelled.update(
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Running.' } },
      600
    )
    expect(cancelled.childWork.restated(650)).toHaveLength(1)
    const cancelEvents = cancelled.apply(
      cancelled.translator.promptResult('msg-1', { stopReason: 'cancelled' }, 1_000, 'stop'),
      1_000
    )
    expect(cancelled.blocks(cancelEvents)).toEqual([
      expect.objectContaining({ taskId: 'call_cancel', state: 'idle', settledAt: 1_000 })
    ])
    expect(cancelled.translator.backgroundTasks.runningIds).toEqual([])
    expect(cancelled.childWork.restated(1_100)).toEqual([])

    // Prompt error settles in-turn task to unverifiable, clears dock, and still accepts a late result.
    const errored = createHarness()
    errored.translator.openPrompt('msg-1', 10)
    errored.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_err',
        title: 'sleep 10',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { CommandLine: 'sleep 10' }
      },
      100
    )
    errored.update(
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Running.' } },
      600
    )
    const errEvents = errored.apply(
      errored.translator.promptFailed('msg-1', new Error('stream failed'), 1_000),
      1_000
    )
    expect(errored.blocks(errEvents)).toEqual([
      expect.objectContaining({ taskId: 'call_err', state: 'unverifiable', settledAt: 1_000 })
    ])
    expect(errored.childWork.restated(1_100)).toEqual([])
    const lateDone = errored.update(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_err',
        kind: 'execute',
        status: 'completed',
        rawOutput: { exit_code: 0 },
        content: [{ type: 'content', content: { type: 'text', text: 'LATE_OK' } }]
      },
      2_000
    )
    expect(errored.blocks(lateDone)).toEqual([
      expect.objectContaining({ taskId: 'call_err', state: 'done', summary: 'LATE_OK' })
    ])
    expect(errored.childWork.restated(2_100)).toEqual([])

    // Daemon still running at normal end_turn leaves live dock so idle session is never pinned busy,
    // while keeping the inline task updatable when the process eventually exits.
    const daemon = createHarness()
    daemon.translator.openPrompt('msg-1', 10)
    daemon.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_daemon',
        title: 'sleep 30',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { CommandLine: 'sleep 30', IsDaemon: true }
      },
      100
    )
    daemon.update(
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'daemon started' } },
      600
    )
    expect(daemon.childWork.restated(650)).toHaveLength(1)
    daemon.apply(daemon.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 1_000), 1_000)
    expect(daemon.evidence.at(-1)).toEqual({
      type: 'removed',
      observedAt: 1_000,
      handle: { idKind: 'task_id', id: 'acp-task:call_daemon' }
    })
    expect(daemon.childWork.restated(1_100)).toEqual([])
    expect(daemon.translator.backgroundTasks.runningIds).toEqual(['call_daemon'])
    expect(daemon.translator.isSyntheticBackgroundTask('call_daemon')).toBe(true)

    const daemonExited = daemon.update(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_daemon',
        kind: 'execute',
        status: 'completed',
        rawOutput: { exit_code: 0 },
        content: [{ type: 'content', content: { type: 'text', text: 'daemon done' } }]
      },
      30_100
    )
    expect(daemon.blocks(daemonExited)).toEqual([
      expect.objectContaining({ taskId: 'call_daemon', state: 'done', summary: 'daemon done' })
    ])
    expect(daemon.translator.backgroundTasks.runningIds).toEqual([])
    expect(daemon.childWork.restated(30_200)).toEqual([])
  })

  it('keeps slow worker-start and check --wait calls as plain tool calls while handing off ordinary slow commands', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    const usage = { sessionUpdate: 'usage_update', used: 12_000, size: 1_048_576 }
    const startExec = (toolCallId: string, commandLine: string) => ({
      sessionUpdate: 'tool_call',
      toolCallId,
      name: 'run_command',
      kind: 'execute',
      status: 'in_progress',
      title: commandLine,
      rawInput: { CommandLine: commandLine, WaitMsBeforeAsync: 10_000 }
    })
    const finishExec = (toolCallId: string, output: string) => ({
      sessionUpdate: 'tool_call_update',
      toolCallId,
      name: 'run_command',
      kind: 'execute',
      status: 'completed',
      rawOutput: { output, exit_code: 0 },
      content: [{ type: 'content', content: { type: 'text', text: output } }]
    })

    h.update(usage, 100)
    h.update(
      startExec(
        'call_ws_1',
        'orca orchestration worker-start --worktree new-child --repo orca --spec "fix one"'
      ),
      101
    )
    h.update(
      startExec(
        'call_ws_2',
        'cd /repo && "${ORCA_CLI_COMMAND:-orca}" orchestration worker-start --worktree new-child --spec "fix two" && echo started'
      ),
      102
    )
    h.update(
      startExec('call_wait', 'orca orchestration check --wait --timeout-ms 60000 --json'),
      103
    )
    h.update(startExec('call_ordinary', 'sleep 30 && echo ORDINARY_DONE'), 104)

    // Next model step arrives after WaitMsBeforeAsync while all four calls are still in progress.
    const nextStep = [
      ...h.update(usage, 10_100),
      ...h.update(
        { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Waiting.' } },
        10_150
      )
    ]
    expect(h.blocks(nextStep)).toEqual([
      expect.objectContaining({
        taskId: 'call_ordinary',
        kind: 'command',
        label: 'sleep 30 && echo ORDINARY_DONE',
        state: 'working',
        startedAt: 104
      })
    ])
    expect(
      nextStep.filter((event) => event.type === 'item.close').map((event) => event.item)
    ).toEqual(['tool:call_ordinary'])
    expect(h.evidence).toEqual([
      expect.objectContaining({
        type: 'live',
        child: expect.objectContaining({
          handle: { idKind: 'task_id', id: 'acp-task:call_ordinary' }
        })
      })
    ])

    const ws1Done = h.update(finishExec('call_ws_1', '{"dispatchId":"ctx_1"}'), 24_100)
    const ws2Done = h.update(finishExec('call_ws_2', '{"dispatchId":"ctx_2"}'), 25_100)
    const waitDone = h.update(finishExec('call_wait', '{"messages":[]}'), 28_100)
    const ordinaryDone = h.update(finishExec('call_ordinary', 'ORDINARY_DONE'), 30_100)

    expect(h.blocks([...ws1Done, ...ws2Done, ...waitDone])).toEqual([])
    expect(ws1Done).toContainEqual(
      expect.objectContaining({
        type: 'item.close',
        item: 'tool:call_ws_1',
        body: expect.objectContaining({
          state: 'completed',
          exitCode: 0,
          output: expect.objectContaining({ head: '{"dispatchId":"ctx_1"}' })
        })
      })
    )
    expect(ws2Done).toContainEqual(
      expect.objectContaining({
        type: 'item.close',
        item: 'tool:call_ws_2',
        body: expect.objectContaining({
          state: 'completed',
          exitCode: 0,
          output: expect.objectContaining({ head: '{"dispatchId":"ctx_2"}' })
        })
      })
    )
    expect(waitDone).toContainEqual(
      expect.objectContaining({
        type: 'item.close',
        item: 'tool:call_wait',
        body: expect.objectContaining({
          state: 'completed',
          exitCode: 0,
          output: expect.objectContaining({ head: '{"messages":[]}' })
        })
      })
    )
    expect(h.blocks(ordinaryDone)).toEqual([
      expect.objectContaining({
        taskId: 'call_ordinary',
        state: 'done',
        summary: 'ORDINARY_DONE'
      })
    ])

    h.apply(h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 31_000), 31_000)
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
    expect(h.childWork.restated(31_100)).toEqual([])
  })

  it('preserves failed slow worker-start outcomes on their tool calls and keeps turn-end wakes working', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    const usage = { sessionUpdate: 'usage_update', used: 12_000, size: 1_048_576 }
    const startExec = (toolCallId: string, commandLine: string) => ({
      sessionUpdate: 'tool_call',
      toolCallId,
      name: 'run_command',
      kind: 'execute',
      status: 'in_progress',
      title: commandLine,
      rawInput: { CommandLine: commandLine, WaitMsBeforeAsync: 10_000 }
    })

    h.update(usage, 100)
    h.update(
      startExec('call_fail_status', 'orca orchestration worker-start --repo missing --spec "a"'),
      101
    )
    h.update(
      startExec('call_fail_exit', 'orca orchestration worker-start --repo orca --spec "b"'),
      102
    )
    h.update(
      startExec('call_after_turn', 'orca orchestration worker-start --repo orca --spec "c"'),
      103
    )

    const midTurn = h.update(usage, 10_100)
    expect(h.blocks(midTurn)).toEqual([])
    expect(midTurn.filter((event) => event.type === 'item.close')).toEqual([])

    const failedStatus = h.update(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_fail_status',
        name: 'run_command',
        kind: 'execute',
        status: 'failed',
        rawOutput: { exit_code: 1 },
        content: [{ type: 'content', content: { type: 'text', text: 'Error: repo missing' } }]
      },
      15_000
    )
    const failedExit = h.update(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_fail_exit',
        name: 'run_command',
        kind: 'execute',
        status: 'completed',
        rawOutput: { exit_code: 1 },
        content: [{ type: 'content', content: { type: 'text', text: 'Error: worktree exists' } }]
      },
      16_000
    )
    expect(h.blocks([...failedStatus, ...failedExit])).toEqual([])
    expect(failedStatus).toContainEqual(
      expect.objectContaining({
        type: 'item.close',
        item: 'tool:call_fail_status',
        body: expect.objectContaining({
          state: 'failed',
          exitCode: 1,
          output: expect.objectContaining({ head: 'Error: repo missing' })
        })
      })
    )
    expect(failedExit).toContainEqual(
      expect.objectContaining({
        type: 'item.close',
        item: 'tool:call_fail_exit',
        body: expect.objectContaining({
          state: 'completed',
          exitCode: 1,
          output: expect.objectContaining({ head: 'Error: worktree exists' })
        })
      })
    )

    // Turn ends while call_after_turn is still running: close cleanly without a background-task row.
    const ended = h.apply(
      h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 17_000),
      17_000
    )
    expect(h.blocks(ended)).toEqual([])
    expect(ended).toContainEqual(
      expect.objectContaining({
        type: 'item.close',
        item: 'tool:call_after_turn',
        body: expect.objectContaining({ state: 'completed' })
      })
    )
    expect(h.translator.backgroundTasks.runningIds).toEqual([])

    // Late update does not open a spurious wake turn, while the agent's follow-up reply still wakes.
    const lateUpdate = h.update(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_after_turn',
        kind: 'execute',
        status: 'completed',
        rawOutput: { exit_code: 0 }
      },
      25_000
    )
    expect(h.blocks(lateUpdate)).toEqual([])
    expect(lateUpdate.some((event) => event.type === 'turn.open')).toBe(false)

    const wake = h.update(
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Worker c started.' }
      },
      25_100
    )
    expect(wake).toContainEqual(expect.objectContaining({ type: 'turn.open' }))
  })
})

it.each(['same', 'earlier'])(
  'keeps the %s-turn daemon schedule and command through a quota notice',
  (when) => {
    const h = createHarness()
    h.translator.openPrompt('msg', 10)
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'cmd',
        name: 'run_command',
        kind: 'execute',
        title: 'server',
        status: 'in_progress',
        rawInput: { CommandLine: 'server', IsDaemon: true }
      },
      100
    )
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'timer',
        name: 'schedule',
        title: 'schedule',
        kind: 'other',
        status: 'in_progress',
        rawInput: { DurationSeconds: 600, IsDaemon: true }
      },
      200
    )
    if (when === 'earlier') {
      h.update(
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Running.' } },
        220
      )
      h.apply(h.translator.promptResult('msg', { stopReason: 'end_turn' }, 250), 250)
      h.translator.openPrompt('next', 280)
    }
    h.update(
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '\n⚠ You have exhausted your quota on this model.\n' }
      },
      300
    )
    const end = h.apply(
      h.translator.promptResult(
        when === 'earlier' ? 'next' : 'msg',
        { stopReason: 'end_turn' },
        400
      ),
      400
    )
    if (when === 'same') {
      expect(h.blocks(end)).toContainEqual(
        expect.objectContaining({ taskId: 'timer', state: 'unverifiable' })
      )
    }
    expect(h.translator.usageLimitWork(500)).toBe('schedule-or-workflow')
    h.update({ sessionUpdate: 'tool_call_update', toolCallId: 'timer', status: 'completed' }, 600)
    expect(h.translator.usageLimitWork(700)).toBe('command')
    expect(h.translator.usageLimitWork(4_000_000)).toBeUndefined()
  }
)

it.each(['20s cron', '5m timer', '40m timer'] as const)(
  'bounds the account hold from the first quota failure for a %s',
  (kind) => {
    const h = createHarness()
    const start = 60_000
    const work = (at: number) => h.translator.usageLimitWork(at)
    const quota = (at: number) =>
      h.update(
        {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '\n⚠ You have exhausted your quota on this model.\n' }
        },
        at
      )
    h.translator.openPrompt('schedule', 10)
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'timer',
        name: 'schedule',
        title: 'schedule',
        kind: 'other',
        status: 'in_progress',
        rawInput: {
          IsDaemon: true,
          DurationSeconds: kind === '20s cron' ? 20 : kind === '5m timer' ? 300 : 2400
        }
      },
      100
    )
    h.apply(h.translator.promptResult('schedule', { stopReason: 'end_turn' }, 200), 200)
    h.translator.openPrompt('limited', start - 100)
    quota(start - 1)
    h.apply(h.translator.promptResult('limited', { stopReason: 'end_turn' }, start), start)
    const update = (status: string, at: number) =>
      h.update({ sessionUpdate: 'tool_call_update', toolCallId: 'timer', status }, at)
    if (kind === '5m timer') {
      expect(work(300_000 - 1)).toBe('schedule-or-workflow')
      update('completed', 300_000)
      expect(work(300_000)).toBeUndefined()
      return
    }
    if (kind === '20s cron') {
      for (let elapsed = 20_000; elapsed < 900_000; elapsed += 20_000) {
        const at = start + elapsed
        update('in_progress', at - 3)
        h.update(
          { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Timer fired.' } },
          at - 2
        )
        quota(at - 1)
        h.apply(h.translator.endAgentTurn(at), at)
      }
    }
    expect(work(start + 899_999)).toBe('schedule-or-workflow')
    expect(work(start + 900_000)).toBeUndefined()
    expect(h.translator.backgroundTasks.runningIds).toEqual(['timer'])
    if (kind === '40m timer') {
      h.translator.openPrompt('recovered', start + 910_000)
      h.apply(
        h.translator.promptResult('recovered', { stopReason: 'end_turn' }, start + 911_000),
        start + 911_000
      )
      h.translator.openPrompt('limited-again', start + 920_000)
      quota(start + 921_000)
      h.apply(
        h.translator.promptResult('limited-again', { stopReason: 'end_turn' }, start + 922_000),
        start + 922_000
      )
      expect(work(start + 923_000)).toBe('schedule-or-workflow')
    }
  }
)
