import { describe, expect, it } from 'vitest'
import { isBackgroundTaskBlock } from '../../../shared/native-chat/native-chat-types'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { OPENCODE_ACP_DIALECT } from '../acp-dialects/opencode-dialect'
import { KILO_LAUNCH_SPEC } from '../../kilo/kilo-acp-launch-spec'
import { MIMO_LAUNCH_SPEC } from '../../mimo/mimo-acp-launch-spec'
import { AcpTimelineTranslator } from './acp-timeline-translator'

const SESSION = 'oc-session-1'
const DIALECT = { ...OPENCODE_ACP_DIALECT, reactiveWakeups: true as const }

function createHarness() {
  const translator = new AcpTimelineTranslator({ sessionId: SESSION, dialect: DIALECT })
  const update = (body: Record<string, unknown>, at: number) =>
    translator.notification('session/update', { sessionId: SESSION, update: body }, at)
  const blocks = (events: ProviderTimelineEvent[]) =>
    events.flatMap((event) =>
      event.type === 'item.update' && event.body.kind === 'message'
        ? event.body.blocks.filter(isBackgroundTaskBlock)
        : []
    )
  return { translator, update, blocks }
}

function emitBackgroundShell(
  update: (body: Record<string, unknown>, at: number) => ProviderTimelineEvent[],
  at: number,
  metadata?: Record<string, unknown>
) {
  update(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_bg',
      title: 'shell',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { command: 'gh run watch', background: true }
    },
    at
  )
  return update(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_bg',
      status: 'completed',
      rawOutput: {
        metadata: { status: 'running', shellID: 'sh_1', pid: 123, ...metadata }
      }
    },
    at + 1
  )
}

describe('OpenCode background shell tasks', () => {
  it('pins a completed shell receipt carrying running metadata as a working background task', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    const events = emitBackgroundShell(h.update, 100)
    expect(h.blocks(events)).toEqual([
      expect.objectContaining({
        type: 'background-task',
        taskId: 'sh_1',
        state: 'working',
        kind: 'command',
        parentToolUseId: 'call_bg',
        label: 'gh run watch'
      })
    ])
  })

  it('pins no task when the receipt lacks a running shell', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    const events = h.update(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_done',
        status: 'completed',
        rawOutput: { metadata: { output: 'done', exit: 0 } }
      },
      100
    )
    expect(h.blocks(events)).toEqual([])
  })

  it('keeps the task working through turn end and settles it unverifiable on the wake', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    emitBackgroundShell(h.update, 100)
    h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 200)
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_1'])

    const wake = h.update(
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'msg_wake',
        content: { type: 'text', text: 'The background job finished.' }
      },
      1_000
    )
    expect(wake).toContainEqual(
      expect.objectContaining({ type: 'turn.open', turn: expect.stringContaining('agent:') })
    )
    expect(h.blocks(wake)).toEqual([
      expect.objectContaining({ type: 'background-task', taskId: 'sh_1', state: 'unverifiable' })
    ])
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
  })

  it('settles tasks only once, on the first wake frame', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    emitBackgroundShell(h.update, 100)
    h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 200)

    h.update(
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'msg_wake',
        content: { type: 'text', text: 'Finished.' }
      },
      1_000
    )
    const second = h.update(
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'msg_wake',
        content: { type: 'text', text: ' More output.' }
      },
      1_100
    )
    expect(h.blocks(second).filter((b) => b.taskId === 'sh_1')).toEqual([])
  })

  it.each([
    ['kilo', KILO_LAUNCH_SPEC.dialect],
    ['mimo', MIMO_LAUNCH_SPEC.dialect]
  ])(
    'pins no shell for the %s dialect, which cannot settle one without reactiveWakeups',
    (_name, dialect) => {
      const translator = new AcpTimelineTranslator({ sessionId: SESSION, dialect })
      const events: ProviderTimelineEvent[] = []
      translator.openPrompt('msg-1', 10)
      events.push(
        ...translator.notification(
          'session/update',
          {
            sessionId: SESSION,
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'call_bg',
              status: 'completed',
              rawInput: { command: 'gh run watch' },
              rawOutput: { metadata: { status: 'running', shellID: 'sh_1' } }
            }
          },
          100
        )
      )
      expect(
        events.flatMap((event) =>
          event.type === 'item.update' && event.body.kind === 'message'
            ? event.body.blocks.filter(isBackgroundTaskBlock)
            : []
        )
      ).toEqual([])
    }
  )

  it('keeps a handed-off call working and pins its shell when the running receipt arrives after end_turn', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_bg',
        title: 'shell',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'gh run watch', background: true }
      },
      100
    )
    // The turn ends while the call still reads in_progress: Orca hands it off keyed by the call id.
    h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 200)
    expect(h.translator.backgroundTasks.runningIds).toEqual(['call_bg'])

    // The completed receipt carrying running-shell metadata arrives late.
    const events = h.update(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_bg',
        status: 'completed',
        rawOutput: { metadata: { status: 'running', shellID: 'sh_1' } }
      },
      300
    )
    const tasks = h.blocks(events)
    // The call-keyed task must not latch 'done', and the shell must pin beside it.
    expect(tasks).not.toContainEqual(expect.objectContaining({ taskId: 'call_bg', state: 'done' }))
    expect(tasks).toContainEqual(
      expect.objectContaining({ taskId: 'sh_1', state: 'working', label: 'gh run watch' })
    )
    expect(h.translator.backgroundTasks.runningIds.sort()).toEqual(['call_bg', 'sh_1'])
  })

  it('keeps the command label on a shell pinned after a restart restate', () => {
    // Orca restarted after end_turn: the saved call-keyed task is restated into a fresh translator.
    const h = createHarness()
    h.translator.backgroundTasks.restate(
      {
        type: 'background-task',
        taskId: 'call_bg',
        parentToolUseId: 'call_bg',
        state: 'working',
        kind: 'command',
        label: 'gh run watch'
      },
      SESSION
    )

    const events = h.update(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_bg',
        status: 'completed',
        rawOutput: { metadata: { status: 'running', shellID: 'sh_1' } }
      },
      100
    )
    expect(h.blocks(events)).toContainEqual(
      expect.objectContaining({ taskId: 'sh_1', state: 'working', label: 'gh run watch' })
    )
  })

  it('does not settle pinned tasks on a dropped frame that minted no accepted wake', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    h.update(
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'agent-msg-1',
        content: { type: 'text', text: 'Working on it.' }
      },
      90
    )
    emitBackgroundShell(h.update, 100)
    h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 200)

    // A late chunk of a message whose turn ended: minted-but-rejected, so no settlement.
    h.update(
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'agent-msg-1',
        content: { type: 'text', text: 'late noise' }
      },
      300
    )
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_1'])

    // A usage_update mints no wake turn, so it must not drain the queue either.
    h.update(
      {
        sessionUpdate: 'usage_update',
        used: 100,
        size: 200_000
      },
      400
    )
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_1'])

    const wake = h.update(
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'msg_wake',
        content: { type: 'text', text: 'The background job finished.' }
      },
      1_000
    )
    expect(h.blocks(wake)).toEqual([
      expect.objectContaining({ type: 'background-task', taskId: 'sh_1', state: 'unverifiable' })
    ])
  })
})
