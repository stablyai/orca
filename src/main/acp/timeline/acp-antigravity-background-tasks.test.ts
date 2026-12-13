import { describe, expect, it } from 'vitest'
import { isBackgroundTaskBlock } from '../../../shared/native-chat/native-chat-types'
import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { GENERIC_ACP_DIALECT, type AcpDialect } from '../acp-dialects/acp-dialect'
import { AcpLiveChildWork } from '../journal/acp-live-child-work'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { AcpTimelineTranslator } from './acp-timeline-translator'
import { acpPromptTurnId } from './acp-prompt-turns'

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

  it('settles non-zero exit codes as blocked and clears live child work', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_fail',
        name: 'run_command',
        title: 'sleep 3 && exit 1',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { CommandLine: 'sleep 3 && exit 1', WaitMsBeforeAsync: 500 }
      },
      100
    )
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_manage',
        name: 'manage_task',
        title: 'Run manage_task',
        kind: 'other',
        status: 'in_progress',
        rawInput: { Action: 'list' }
      },
      600
    )
    expect(h.translator.backgroundTasks.runningIds).toEqual(['call_fail'])
    expect(h.childWork.restated(650)).toHaveLength(1)

    const failed = h.update(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_fail',
        kind: 'execute',
        status: 'completed',
        rawOutput: { exit_code: 1 },
        content: [{ type: 'content', content: { type: 'text', text: 'FAIL_MARKER' } }]
      },
      3_100
    )
    expect(h.blocks(failed)).toEqual([
      expect.objectContaining({
        taskId: 'call_fail',
        state: 'blocked',
        settledAt: 3_100,
        error: 'FAIL_MARKER'
      })
    ])
    expect(h.childWork.restated(3_200)).toEqual([])
  })

  it('ignores pending approval calls, non-execute tools, and non-Antigravity dialects', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_pending',
        name: 'run_command',
        title: 'rm -rf dist',
        kind: 'execute',
        status: 'pending',
        rawInput: { CommandLine: 'rm -rf dist' }
      },
      100
    )
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_subagent',
        name: 'invoke_subagent',
        title: 'Invoke subagent',
        kind: 'other',
        status: 'in_progress'
      },
      110
    )
    const spoken = h.update(
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Waiting on approval.' }
      },
      200
    )
    expect(h.blocks(spoken)).toEqual([])
    expect(h.evidence).toEqual([])

    const generic = createHarness(GENERIC_ACP_DIALECT)
    generic.translator.openPrompt('msg-1', 10)
    generic.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_generic',
        name: 'run_command',
        title: 'sleep 5',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'sleep 5' }
      },
      100
    )
    const genericSpoken = generic.update(
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Still running.' }
      },
      200
    )
    expect(generic.blocks(genericSpoken)).toEqual([])
    expect(generic.evidence).toEqual([])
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

  it('drops a still-running task from the live dock before its turn end is published', () => {
    const published: string[] = []
    const lane = new AcpStructuredLane({
      sink: {
        tryAppendTransition: (transition) => {
          if (transition.steps.some((step) => step.kind === 'settlement')) {
            published.push('turn-end')
          }
          transition.onPublished?.()
          return { accepted: true as const }
        }
      },
      sessionId: 'orca-session-1',
      agent: 'antigravity',
      agentName: 'Antigravity',
      generation: 'gen-1',
      providerSessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      logger: { warn: () => {}, error: () => {} },
      onInputAccepted: () => {},
      onFailed: () => {},
      onChildWorkEvidence: (items) => published.push(...items.map((item) => item.type))
    })
    const update = (body: Record<string, unknown>, at: number) =>
      lane.apply(
        lane.translator.notification('session/update', { sessionId: SESSION, update: body }, at)
      )
    lane.apply(lane.translator.openPrompt('msg-1', 10).events)
    update(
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
    update(
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'daemon started' } },
      600
    )
    lane.apply(lane.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 1_000))
    lane.dispose()

    expect(published.slice(0, 3)).toEqual(['live', 'removed', 'turn-end'])
  })

  it('preserves a running schedule when an unprompted turn is preempted by a new prompt', () => {
    const h = createHarness()
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_wakeup_sched',
        name: 'schedule',
        title: 'Run schedule',
        kind: 'other',
        status: 'in_progress',
        rawInput: { CronExpression: '*/5 * * * *', IsDaemon: true, Prompt: 'Check CI' }
      },
      100
    )
    expect(h.translator.agentTurnCalls()?.running).toBe(true)

    h.apply(h.translator.openPrompt('msg-preempt', 200).events, 200)
    h.update(
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Next turn.' } },
      210
    )
    expect(h.translator.backgroundTasks.runningIds).toEqual(['call_wakeup_sched'])
    expect(h.translator.isSyntheticBackgroundTask('call_wakeup_sched')).toBe(true)
    expect(h.translator.backgroundTasks.hidesFromChildWork('call_wakeup_sched')).toBe(true)

    const settled = h.update(
      { sessionUpdate: 'tool_call_update', toolCallId: 'call_wakeup_sched', status: 'completed' },
      500
    )
    expect(h.blocks(settled)).toEqual([
      expect.objectContaining({ taskId: 'call_wakeup_sched', state: 'done', settledAt: 500 })
    ])
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
  })
})

describe('Antigravity in-turn schedule handoff', () => {
  const schedule = (toolCallId: string, rawInput: Record<string, unknown>) => ({
    sessionUpdate: 'tool_call',
    toolCallId,
    name: 'schedule',
    title: 'Run schedule',
    kind: 'other',
    status: 'in_progress',
    rawInput
  })
  const say = (text: string) => ({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text }
  })

  it('surfaces a running schedule mid-turn as a monitor task and settles it on completion', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    h.update(
      schedule('call_timer', { DurationSeconds: 1200, Prompt: 'Check CI\nthen report' }),
      100
    )

    const midTurn = h.update(say('Timer set.'), 200)
    expect(h.blocks(midTurn)).toEqual([
      expect.objectContaining({
        taskId: 'call_timer',
        kind: 'monitor',
        label: 'schedule 20m 0s: Check CI',
        state: 'working',
        startedAt: 100
      })
    ])
    expect(h.evidence).toEqual([
      expect.objectContaining({
        type: 'live',
        child: expect.objectContaining({
          kind: 'monitor',
          description: 'schedule 20m 0s: Check CI'
        })
      })
    ])

    const fired = h.update(
      { sessionUpdate: 'tool_call_update', toolCallId: 'call_timer', status: 'completed' },
      1_200_100
    )
    expect(h.blocks(fired)).toEqual([
      expect.objectContaining({ taskId: 'call_timer', state: 'done', settledAt: 1_200_100 })
    ])
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
    expect(h.childWork.restated(1_200_200)).toEqual([])
  })

  it('labels a cron schedule and falls back to the tool name without schedule input', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    h.update(schedule('call_cron', { CronExpression: '*/5 * * * *', Prompt: 'Poll' }), 100)
    const second = h.update(schedule('call_bare', {}), 110)
    const spoken = h.update(say('Scheduled.'), 200)
    expect([...h.blocks(second), ...h.blocks(spoken)]).toEqual([
      expect.objectContaining({ taskId: 'call_cron', label: 'schedule */5 * * * *: Poll' }),
      expect.objectContaining({ taskId: 'call_bare', label: 'schedule' })
    ])
  })

  it('settles a schedule on cancel and turn error, and demotes a cron schedule at end_turn', () => {
    const cancelled = createHarness()
    cancelled.translator.openPrompt('msg-1', 10)
    cancelled.update(schedule('call_s', { DurationSeconds: 60 }), 100)
    cancelled.update(say('Waiting.'), 200)
    const cancelEvents = cancelled.apply(
      cancelled.translator.promptResult('msg-1', { stopReason: 'cancelled' }, 1_000, 'stop'),
      1_000
    )
    expect(cancelled.blocks(cancelEvents)).toEqual([
      expect.objectContaining({ taskId: 'call_s', state: 'idle', settledAt: 1_000 })
    ])
    expect(cancelled.childWork.restated(1_100)).toEqual([])

    const errored = createHarness()
    errored.translator.openPrompt('msg-1', 10)
    errored.update(schedule('call_s', { DurationSeconds: 60 }), 100)
    errored.update(say('Waiting.'), 200)
    const errEvents = errored.apply(
      errored.translator.promptFailed('msg-1', new Error('stream failed'), 1_000),
      1_000
    )
    expect(errored.blocks(errEvents)).toEqual([
      expect.objectContaining({ taskId: 'call_s', state: 'unverifiable', settledAt: 1_000 })
    ])
    expect(errored.childWork.restated(1_100)).toEqual([])

    const cron = createHarness()
    cron.translator.openPrompt('msg-1', 10)
    cron.update(schedule('call_cron', { CronExpression: '*/5 * * * *', IsDaemon: true }), 100)
    cron.update(say('Polling every 5 minutes.'), 200)
    expect(cron.childWork.restated(250)).toHaveLength(1)
    cron.apply(cron.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 1_000), 1_000)
    expect(cron.childWork.restated(1_100)).toEqual([])
    expect(cron.translator.backgroundTasks.runningIds).toEqual(['call_cron'])
    expect(cron.translator.backgroundTasks.hidesFromChildWork('call_cron')).toBe(true)
  })

  it('keeps a schedule live across a concurrent steer', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    h.update(schedule('call_s', { DurationSeconds: 60 }), 100)
    h.apply(
      h.translator.promptResult(
        'msg-1',
        { stopReason: 'end_turn' },
        200,
        undefined,
        acpPromptTurnId('msg-2')
      ),
      200
    )
    h.apply(h.translator.openPrompt('msg-2', 210).events, 210)
    expect(h.translator.backgroundTasks.hidesFromChildWork('call_s')).toBe(false)
    expect(h.childWork.restated(300)).toHaveLength(1)
    h.apply(h.translator.promptResult('msg-2', { stopReason: 'end_turn' }, 400), 400)
    expect(h.translator.backgroundTasks.hidesFromChildWork('call_s')).toBe(true)
    expect(h.childWork.restated(500)).toEqual([])
  })
})

describe('Antigravity background-wait activity', () => {
  const run = (toolCallId: string, command: string) => ({
    sessionUpdate: 'tool_call',
    toolCallId,
    name: 'run_command',
    kind: 'execute',
    status: 'in_progress',
    title: command,
    rawInput: { CommandLine: command, WaitMsBeforeAsync: 500 }
  })
  const say = (text: string) => ({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text }
  })
  const usage = { sessionUpdate: 'usage_update', used: 1_000, size: 200_000 }
  const done = (toolCallId: string) => ({
    sessionUpdate: 'tool_call_update',
    toolCallId,
    kind: 'execute',
    status: 'completed',
    rawOutput: { exit_code: 0 }
  })
  const activity = (events: ProviderTimelineEvent[]) =>
    events.flatMap((event) => (event.type === 'activity' ? [event.text] : []))

  it('shows the wait after a reply step and follows the live task count until the last settles', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    h.update(run('call_a', 'sleep 5'), 100)
    h.update(run('call_b', 'sleep 9'), 110)
    expect(activity(h.update(say('Both started.'), 700))).toEqual([])
    expect(activity(h.update(usage, 800))).toEqual(['Waiting for 2 background tasks…'])
    expect(activity(h.update(done('call_a'), 5_100))).toEqual(['Waiting for 1 background task…'])
    expect(activity(h.update(done('call_b'), 9_100))).toEqual([null])
    expect(activity(h.update(usage, 9_200))).toEqual([])
  })

  it('clears when a new model step begins', () => {
    for (const next of [
      say('Checking.'),
      { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Hmm' } },
      run('call_next', 'ls'),
      { sessionUpdate: 'plan', entries: [{ content: 'x', status: 'pending', priority: 'low' }] }
    ]) {
      const h = createHarness()
      h.translator.openPrompt('msg-1', 10)
      h.update(run('call_a', 'sleep 60'), 100)
      h.update(say('Started.'), 700)
      expect(activity(h.update(usage, 800))).toEqual(['Waiting for 1 background task…'])
      expect(activity(h.update(next, 900))).toEqual([null])
    }
  })

  it('stays silent while a foreground call runs or no background task remains', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    expect(activity(h.update(say('Hello.'), 100))).toEqual([])
    expect(activity(h.update(usage, 200))).toEqual([])
    h.update(run('call_a', 'sleep 60'), 300)
    h.update(say('Started.'), 900)
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_read',
        name: 'view_file',
        title: 'Read x',
        kind: 'read',
        status: 'in_progress',
        rawInput: { AbsolutePath: '/tmp/x' }
      },
      950
    )
    expect(activity(h.update(usage, 1_000))).toEqual([])
  })

  it('waits on a task that a concurrent steer carried into the next turn', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    h.update(run('call_a', 'sleep 60'), 100)
    h.update(say('Started.'), 700)
    h.apply(
      h.translator.promptResult(
        'msg-1',
        { stopReason: 'end_turn' },
        800,
        undefined,
        acpPromptTurnId('msg-2')
      ),
      800
    )
    h.apply(h.translator.openPrompt('msg-2', 810).events, 810)
    h.update(say('Still on it.'), 900)
    expect(activity(h.update(usage, 1_000))).toEqual(['Waiting for 1 background task…'])
    expect(activity(h.update(done('call_a'), 60_100))).toEqual([null])
  })
})
