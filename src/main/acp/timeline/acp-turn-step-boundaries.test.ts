import { describe, expect, it } from 'vitest'
import { isAgentSessionReplyBoundaryFrame } from '../../../shared/agent-session/journal/agent-session-reply-boundary'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import { AcpTimelineTranslator } from './acp-timeline-translator'
import { ACP_ANONYMOUS_TEXT_STREAM } from './acp-turn-messages'

const SESSION = 'agy-session-1'

const update = (body: Record<string, unknown>) => ({ sessionId: SESSION, update: body })
const text = (value: string) =>
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } })
const thought = (value: string) =>
  update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: value } })
const usage = (used: number) => update({ sessionUpdate: 'usage_update', used, size: 1_048_576 })
const call = (toolCallId: string, name: string) =>
  update({
    sessionUpdate: 'tool_call',
    toolCallId,
    name,
    title: `Run ${name}`,
    status: 'in_progress'
  })
const callDone = (toolCallId: string, name: string) =>
  update({
    sessionUpdate: 'tool_call_update',
    toolCallId,
    name,
    title: `Run ${name}`,
    status: 'completed'
  })

function run(translator: AcpTimelineTranslator, frames: readonly unknown[]) {
  return frames.flatMap((frame, index) =>
    translator.notification('session/update', frame, 100 + index)
  )
}

function boundaryItems(events: ReturnType<typeof run>) {
  return events.flatMap((event) =>
    event.type === 'item.update' &&
    event.body.kind === 'status' &&
    isAgentSessionReplyBoundaryFrame(event.body.providerFrame)
      ? [event]
      : []
  )
}

describe('AcpTurnStepBoundaries (Antigravity in-turn wakeups)', () => {
  it('splits a direct wakeup reply into a new message and emits a reply boundary (numbered and unnumbered)', () => {
    const frames = [
      thought('Delegating to subagent.'),
      usage(1000),
      call('c1', 'invoke_subagent'),
      callDone('c1', 'invoke_subagent'),
      text('Started the subagent.'),
      usage(1200),
      // Subagent wakes the parent with a direct reply (no thought or tool call).
      text('\n\nSubagent finished with 42.'),
      usage(1400)
    ]

    const numbered = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      numbersMessages: true
    })
    numbered.openPrompt('send-1', 1)
    const numberedEvents = run(numbered, frames)
    const assistantDeltas = numberedEvents.flatMap((event) =>
      event.type === 'text.delta' && event.channel === 'assistant' ? [event] : []
    )
    expect(assistantDeltas.map((event) => event.item)).toEqual([
      { id: 'turn-message:["prompt:send-1",2]' },
      { id: 'turn-message:["prompt:send-1",3]' }
    ])
    expect(boundaryItems(numberedEvents)).toHaveLength(1)
    expect(
      numberedEvents.some(
        (event) =>
          event.type === 'text.close' &&
          'id' in event.item &&
          event.item.id === 'turn-message:["prompt:send-1",2]'
      )
    ).toBe(true)

    const unnumbered = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      numbersMessages: false
    })
    unnumbered.openPrompt('send-1', 1)
    const unnumberedEvents = run(unnumbered, frames)
    expect(boundaryItems(unnumberedEvents)).toHaveLength(1)
    expect(
      unnumberedEvents.some(
        (event) =>
          event.type === 'text.close' &&
          'stream' in event.item &&
          event.item.stream === ACP_ANONYMOUS_TEXT_STREAM
      )
    ).toBe(true)
  })

  it('emits a reply boundary before tool-only and thought wakeups, while leaving pre-tool narration unbounded', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      numbersMessages: true
    })
    translator.openPrompt('send-1', 1)

    // Pre-tool narration: text -> usage_update -> tool_call (same model step, must NOT emit boundary).
    const narrationEvents = run(translator, [
      text('Let me launch the worker.'),
      usage(1000),
      call('c1', 'invoke_subagent'),
      callDone('c1', 'invoke_subagent')
    ])
    expect(boundaryItems(narrationEvents)).toHaveLength(0)

    // Visible reply -> usage_update -> tool-only wakeup (second usage_update before tool_call).
    const toolWakeupEvents = run(translator, [
      text('Launched Worker, waiting for it.'),
      usage(1200),
      usage(1500),
      call('c2', 'run_command'),
      callDone('c2', 'run_command'),
      text('\n\nVerified 99.'),
      usage(1700)
    ])
    expect(boundaryItems(toolWakeupEvents)).toHaveLength(1)
    const boundaryIdx = toolWakeupEvents.findIndex(
      (event) =>
        event.type === 'item.update' &&
        event.body.kind === 'status' &&
        isAgentSessionReplyBoundaryFrame(event.body.providerFrame)
    )
    const wakeupToolIdx = toolWakeupEvents.findIndex(
      (event) => event.type === 'item.open' && event.body.kind === 'tool-call'
    )
    expect(boundaryIdx).toBeGreaterThan(-1)
    expect(boundaryIdx).toBeLessThan(wakeupToolIdx)

    // Thought wakeup after second visible reply.
    const thoughtWakeupEvents = run(translator, [
      thought('Second subagent arrived.'),
      usage(1900),
      text('\n\nFinal update.'),
      usage(2100)
    ])
    expect(boundaryItems(thoughtWakeupEvents)).toHaveLength(1)
  })

  it('produces identical deterministic keys on kept-agent replay and does not affect generic dialects', () => {
    const frames = [text('First reply.'), usage(1000), text('\n\nSecond reply.'), usage(1200)]

    const live = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      numbersMessages: true
    })
    live.openPrompt('send-1', 1)
    const liveEvents = run(live, frames)

    const replayed = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      numbersMessages: true
    })
    replayed.openPrompt('send-1', 2, undefined, true, undefined)
    const replayedEvents = run(replayed, frames)

    expect(boundaryItems(replayedEvents).map((event) => event.item)).toEqual(
      boundaryItems(liveEvents).map((event) => event.item)
    )

    const generic = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: GENERIC_ACP_DIALECT,
      numbersMessages: true
    })
    generic.openPrompt('send-1', 1)
    expect(boundaryItems(run(generic, frames))).toHaveLength(0)
  })

  it('emits a reply boundary before a wakeup tool call after a user/system wakeup message, while keeping concurrent completions from splitting pre-tool narration', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      numbersMessages: true
    })
    translator.openPrompt('send-1', 1)

    // A background task settling between pre-tool narration and that step's own tool call must not split it.
    const concurrent = run(translator, [
      update({
        sessionUpdate: 'tool_call',
        toolCallId: 'bg',
        name: 'run_command',
        kind: 'execute',
        title: 'orca worktree rm old',
        status: 'in_progress',
        rawInput: { CommandLine: 'orca worktree rm old', WaitMsBeforeAsync: 500 }
      }),
      text('Checking now...'),
      usage(900),
      callDone('bg', 'run_command'),
      call('real', 'read_file'),
      callDone('real', 'read_file')
    ])
    expect(boundaryItems(concurrent)).toHaveLength(0)

    // After a completed reply, an injected wakeup message (user_message_chunk) followed by a tool call emits a reply boundary.
    const userChunkWakeup = run(translator, [
      text('Answer emitted while background task still runs.'),
      usage(1000),
      update({
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: '<SYSTEM_MESSAGE>' }
      }),
      call('check', 'manage_task'),
      callDone('check', 'manage_task'),
      text('NO_REPLY'),
      usage(1200)
    ])
    const boundaryIdx = userChunkWakeup.findIndex(
      (event) =>
        event.type === 'item.update' &&
        event.body.kind === 'status' &&
        isAgentSessionReplyBoundaryFrame(event.body.providerFrame)
    )
    const wakeupToolIdx = userChunkWakeup.findIndex(
      (event) =>
        event.type === 'item.open' &&
        event.body.kind === 'tool-call' &&
        event.body.callId === 'check'
    )
    expect(boundaryIdx).toBeGreaterThan(-1)
    expect(boundaryIdx).toBeLessThan(wakeupToolIdx)
  })
})
