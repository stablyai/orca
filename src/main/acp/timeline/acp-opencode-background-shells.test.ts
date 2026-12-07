import { describe, expect, it } from 'vitest'
import { isBackgroundTaskBlock } from '../../../shared/native-chat/native-chat-types'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { OPENCODE_ACP_DIALECT } from '../acp-dialects/opencode-dialect'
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
})
