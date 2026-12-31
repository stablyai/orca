import { describe, expect, it } from 'vitest'
import { isAgentSessionReplyBoundaryFrame } from '#shared/agent-session/journal/agent-session-reply-boundary'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import { DEVIN_ACP_DIALECT } from '../acp-dialects/devin-dialect'
import { AcpTimelineTranslator } from './acp-timeline-translator'

const SESSION = 'agy-session-1'

const update = (body: Record<string, unknown>) => ({ sessionId: SESSION, update: body })
const text = (value: string) =>
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } })
const usage = (used: number) => update({ sessionUpdate: 'usage_update', used, size: 1_048_576 })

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
})

describe('AcpTurnStepBoundaries (Devin Stop hook)', () => {
  const blocked = {
    'cognition.ai/eventType': 'hook_execution',
    'cognition.ai/phase': 'stop',
    'cognition.ai/decision': 'block'
  }
  const toolCall = (meta: Record<string, string>, status = 'completed') =>
    update({
      sessionUpdate: 'tool_call',
      toolCallId: 'hook-1',
      title: 'Hook block (stop)',
      status,
      _meta: meta
    })
  const devinEvents = (frames: readonly unknown[]) => {
    const translator = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: DEVIN_ACP_DIALECT,
      numbersMessages: true
    })
    translator.openPrompt('send-1', 1)
    return run(translator, frames)
  }

  it('ends the reply right before a blocking Stop hook receipt', () => {
    const events = devinEvents([text('Answer.'), usage(1), usage(1), toolCall(blocked), text('OK')])
    const boundaries = boundaryItems(events)
    expect(boundaries).toHaveLength(1)
    const hook = events.findIndex((event) => 'body' in event && event.body.kind === 'tool-call')
    expect(events.indexOf(boundaries[0]!)).toBe(hook - 1)
  })

  it.each([
    ['another hook phase', toolCall({ ...blocked, 'cognition.ai/phase': 'pre_tool' })],
    ['a hook that lets the agent stop', toolCall({ ...blocked, 'cognition.ai/decision': 'allow' })],
    ['another event', toolCall({ ...blocked, 'cognition.ai/eventType': 'tool_execution' })],
    ['an unfinished hook', toolCall(blocked, 'in_progress')],
    [
      'a user message',
      update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Hi' } })
    ]
  ])('leaves the reply open for %s', (_name, frame) => {
    expect(boundaryItems(devinEvents([text('Checking.'), frame, text('Done.')]))).toHaveLength(0)
  })
})
