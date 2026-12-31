import { describe, expect, it } from 'vitest'
import { isBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import { AcpLiveChildWork } from '../journal/acp-live-child-work'
import { acpPromptTurnId } from './acp-prompt-turns'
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

describe('Antigravity in-turn schedule background-task handoff', () => {
  it('hands off running duration and cron schedule calls mid-turn with readable labels and ignores pending/other calls', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)

    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'timer_dur',
        name: 'schedule',
        title: 'schedule',
        kind: 'other',
        status: 'in_progress',
        rawInput: { DurationSeconds: 1200, Prompt: 'Check   deploy\nstatus' }
      },
      100
    )
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'timer_cron',
        name: 'schedule',
        title: 'schedule',
        kind: 'other',
        status: 'in_progress',
        rawInput: { CronExpression: '*/5 * * * *', Prompt: 'Poll CI build' }
      },
      110
    )
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'timer_pending',
        name: 'schedule',
        title: 'schedule',
        kind: 'other',
        status: 'pending',
        rawInput: { DurationSeconds: 60, Prompt: 'Wait for approval' }
      },
      120
    )
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'other_call',
        name: 'manage_task',
        title: 'manage_task',
        kind: 'other',
        status: 'in_progress',
        rawInput: { Action: 'list' }
      },
      130
    )

    const midTurn = h.update(
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Scheduled.' } },
      200
    )
    expect(h.blocks(midTurn)).toEqual([
      expect.objectContaining({
        taskId: 'timer_dur',
        parentToolUseId: 'timer_dur',
        kind: 'unknown',
        label: 'schedule 20m: Check deploy status',
        state: 'working',
        startedAt: 100
      }),
      expect.objectContaining({
        taskId: 'timer_cron',
        parentToolUseId: 'timer_cron',
        kind: 'unknown',
        label: 'schedule */5 * * * *: Poll CI build',
        state: 'working',
        startedAt: 110
      })
    ])
    expect(h.translator.backgroundTasks.runningIds).toEqual(['timer_dur', 'timer_cron'])
    expect(h.childWork.restated(210)).toHaveLength(2)

    const done = h.update(
      { sessionUpdate: 'tool_call_update', toolCallId: 'timer_dur', status: 'completed' },
      500
    )
    expect(h.blocks(done)).toEqual([
      expect.objectContaining({ taskId: 'timer_dur', state: 'done', settledAt: 500 })
    ])
    const failed = h.update(
      { sessionUpdate: 'tool_call_update', toolCallId: 'timer_cron', status: 'failed' },
      600
    )
    expect(h.blocks(failed)).toEqual([
      expect.objectContaining({ taskId: 'timer_cron', state: 'blocked', settledAt: 600 })
    ])
    expect(h.childWork.restated(610)).toEqual([])
  })

  it('transfers live schedule ownership across steers, preserves schedule-or-workflow usageLimitWork after demotion, and settles on cancel/error', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'timer_steer',
        name: 'schedule',
        title: 'schedule',
        kind: 'other',
        status: 'in_progress',
        rawInput: { DurationSeconds: 90, Prompt: 'Follow up' }
      },
      100
    )
    h.update(
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Waiting.' } },
      200
    )
    h.apply(
      h.translator.promptResult(
        'msg-1',
        { stopReason: 'end_turn' },
        250,
        undefined,
        acpPromptTurnId('msg-2')
      ),
      250
    )
    expect(h.childWork.restated(260)).toHaveLength(1)

    h.translator.openPrompt('msg-2', 280)
    h.update(
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '\n⚠ You have exhausted your quota on this model.\n' }
      },
      300
    )
    h.apply(h.translator.promptResult('msg-2', { stopReason: 'end_turn' }, 350), 350)
    expect(h.childWork.restated(360)).toEqual([])
    expect(h.translator.usageLimitWork(400)).toEqual({ command: false, schedule: true })

    const cancelled = createHarness()
    cancelled.translator.openPrompt('msg-c', 10)
    cancelled.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'timer_c',
        name: 'schedule',
        title: 'schedule',
        kind: 'other',
        status: 'in_progress',
        rawInput: { DurationSeconds: 30 }
      },
      100
    )
    cancelled.update(
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Armed.' } },
      150
    )
    const cancelEvents = cancelled.apply(
      cancelled.translator.promptResult('msg-c', { stopReason: 'cancelled' }, 200, 'stop'),
      200
    )
    expect(cancelled.blocks(cancelEvents)).toEqual([
      expect.objectContaining({ taskId: 'timer_c', state: 'idle', label: 'schedule 30s' })
    ])

    const errored = createHarness()
    errored.translator.openPrompt('msg-e', 10)
    errored.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'timer_e',
        name: 'schedule',
        title: 'schedule',
        kind: 'other',
        status: 'in_progress',
        rawInput: { DurationSeconds: 45 }
      },
      100
    )
    errored.update(
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Armed.' } },
      150
    )
    const errEvents = errored.apply(
      errored.translator.promptFailed('msg-e', new Error('boom'), 200),
      200
    )
    expect(errored.blocks(errEvents)).toEqual([
      expect.objectContaining({ taskId: 'timer_e', state: 'unverifiable', label: 'schedule 45s' })
    ])
  })

  it('leaves non-Antigravity dialects unchanged for kind other schedule calls', () => {
    const h = createHarness({})
    h.translator.openPrompt('msg-1', 10)
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'timer_other',
        name: 'schedule',
        title: 'schedule',
        kind: 'other',
        status: 'in_progress',
        rawInput: { DurationSeconds: 60 }
      },
      100
    )
    const midTurn = h.update(
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi.' } },
      150
    )
    expect(h.blocks(midTurn)).toEqual([])
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
  })

  it.each([false, true] as const)(
    'preserves schedule tool identity on restate with formatted label (liveInTurn=%s)',
    (liveInTurn) => {
      const h = createHarness()
      h.translator.backgroundTasks.restate(
        {
          type: 'background-task',
          taskId: 'timer_restored',
          parentToolUseId: 'timer_restored',
          kind: 'unknown',
          label: 'schedule 5m: Check CI',
          state: 'working',
          startedAt: 100
        },
        SESSION,
        liveInTurn,
        200,
        liveInTurn,
        'schedule'
      )
      expect(h.translator.usageLimitWork(300)).toEqual({ command: false, schedule: true })
      h.update(
        { sessionUpdate: 'tool_call_update', toolCallId: 'timer_restored', status: 'completed' },
        400
      )
      const report = h.update(
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Timer fired.' } },
        410
      )
      expect(report.find((event) => event.type === 'turn.open')).toMatchObject({
        originCallIds: ['timer_restored']
      })
    }
  )

  it('keeps execute identity when structured command input is absent at handoff', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-exec', 10)
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'exec_no_cmd',
        name: 'run_command',
        kind: 'execute',
        status: 'in_progress',
        title: 'run_command',
        rawInput: {}
      },
      100
    )
    h.update(
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Running.' } },
      200
    )
    expect(h.translator.usageLimitWork(210)).toEqual({ command: true, schedule: false })
    h.apply(h.translator.promptResult('msg-exec', { stopReason: 'end_turn' }, 220), 220)
    expect(h.translator.usageLimitWork(250)).toEqual({ command: true, schedule: false })
    h.update(
      { sessionUpdate: 'tool_call_update', toolCallId: 'exec_no_cmd', status: 'completed' },
      300
    )
    const report = h.update(
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } },
      310
    )
    expect(report.find((event) => event.type === 'turn.open')).toMatchObject({
      originCallIds: ['exec_no_cmd']
    })
  })

  it('preserves command and schedule identity across unverifiable expiration and late completion', () => {
    const cmd = createHarness()
    cmd.translator.openPrompt('msg-cmd', 10)
    cmd.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'exec_unv',
        name: 'run_command',
        kind: 'execute',
        status: 'in_progress',
        title: 'run_command',
        rawInput: {}
      },
      100
    )
    cmd.update(
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Running.' } },
      150
    )
    cmd.apply(cmd.translator.promptFailed('msg-cmd', new Error('boom'), 200), 200)
    expect(cmd.translator.usageLimitWork(250)).toEqual({ command: true, schedule: false })
    cmd.translator.ownership.tools.backgrounded.hasUnverified(4_000_000)
    cmd.update(
      { sessionUpdate: 'tool_call_update', toolCallId: 'exec_unv', status: 'in_progress' },
      4_000_100
    )
    expect(cmd.translator.usageLimitWork(4_000_200)).toEqual({ command: true, schedule: false })
    cmd.update(
      { sessionUpdate: 'tool_call_update', toolCallId: 'exec_unv', status: 'completed' },
      4_000_300
    )
    const cmdReport = cmd.update(
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Command done.' } },
      4_000_310
    )
    expect(cmdReport.find((event) => event.type === 'turn.open')).toMatchObject({
      originCallIds: ['exec_unv']
    })

    const sched = createHarness()
    sched.translator.openPrompt('msg-sched', 10)
    sched.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'sched_unv',
        name: 'schedule',
        title: 'schedule',
        kind: 'other',
        status: 'in_progress',
        rawInput: { DurationSeconds: 45, Prompt: 'Check build' }
      },
      100
    )
    sched.update(
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Armed.' } },
      150
    )
    sched.apply(sched.translator.promptFailed('msg-sched', new Error('boom'), 200), 200)
    expect(sched.translator.usageLimitWork(250)).toEqual({ command: false, schedule: true })
    sched.translator.ownership.tools.backgrounded.hasUnverified(4_000_000)
    sched.update(
      { sessionUpdate: 'tool_call_update', toolCallId: 'sched_unv', status: 'completed' },
      4_000_100
    )
    const schedReport = sched.update(
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Schedule done.' } },
      4_000_110
    )
    expect(schedReport.find((event) => event.type === 'turn.open')).toMatchObject({
      originCallIds: ['sched_unv']
    })
  })
})
