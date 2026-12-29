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
  it('finishes a stopped compact reply without reviving its pending tool on a late update', () => {
    const h = createHarness()
    h.translator.openPrompt('stop', 10, { turnId: 'compact:stop', instructions: 'Check the build' })
    const call = { toolCallId: 'pending', kind: 'execute', title: 'Check build' }
    h.update({ ...call, sessionUpdate: 'tool_call', status: 'pending' }, 20)
    const say = (text: string, at: number) =>
      h.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }, at)
    say('Example:\n', 30)
    const last = 'API key not valid. Please pass a valid API key.'
    say(last, 40)
    const stopped = h.translator.promptResult('stop', { stopReason: 'cancelled' }, 50)
    expect(
      stopped.filter((event) => event.type === 'text.delta').map((event) => event.text)
    ).toEqual([last])
    expect(stopped.at(-1)).toMatchObject({ type: 'turn.end', state: 'interrupted' })

    h.update({ ...call, sessionUpdate: 'tool_call_update', status: 'in_progress' }, 60)
    expect(h.translator.ownership.tools.callState(call.toolCallId)).toBeUndefined()
  })

  it('keeps a compact follow-up’s live command through a quoted notice and a failed prompt', () => {
    const h = createHarness()
    h.translator.openPrompt('check', 10, {
      turnId: 'compact:check',
      instructions: 'Check the build'
    })
    const usage = (used: number, at: number) =>
      h.update({ sessionUpdate: 'usage_update', used, size: 100_000 }, at)
    const say = (text: string, at: number) =>
      h.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }, at)

    expect(usage(85_000, 20)).toEqual([])
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'build',
        kind: 'execute',
        status: 'in_progress',
        title: 'Check build',
        rawInput: { CommandLine: 'check-build' }
      },
      30
    )
    const notice = 'API key not valid. Please pass a valid API key.'
    say(notice, 40)
    const events = say(' is the example error.', 50)
    expect(
      events.filter((event) => event.type === 'text.delta').map((event) => event.text)
    ).toEqual([notice, ' is the example error.'])
    expect(h.blocks(events)).toMatchObject([{ taskId: 'build', state: 'working' }])
    expect(
      usage(1200, 60).find((event) => event.type === 'context.usage')?.usage.used
    ).toMatchObject({ usage: { inputTokens: 1200 } })
    const failed = h.apply(h.translator.promptFailed('check', new Error('lost connection'), 70), 70)
    expect(h.blocks(failed)).toMatchObject([{ taskId: 'build', state: 'unverifiable' }])
    expect(h.childWork.restated(80)).toEqual([])
    // These rows join the host command; it has no provider turn key.
    expect([...events, ...failed].some((event) => 'join' in event && event.join?.turn)).toBe(false)
  })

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
})
