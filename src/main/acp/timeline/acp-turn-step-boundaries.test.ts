import { describe, expect, it } from 'vitest'
import { isAgentSessionReplyBoundaryFrame } from '../../../shared/agent-session/journal/agent-session-reply-boundary'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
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
  const user = (value: string) =>
    update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: value } })
  const tool = update({ sessionUpdate: 'tool_call', toolCallId: 'check', title: 'Verify' })
  const thought = update({
    sessionUpdate: 'agent_thought_chunk',
    content: { type: 'text', text: 'Checking' }
  })

  it('keeps a Stop hook verification in the reply, then bounds a real wakeup', () => {
    const lane = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      numbersMessages: true
    })
    lane.openPrompt('send-1', 1)
    const events = run(lane, [
      text('Done.'),
      usage(1000),
      user(
        'The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n'
      ),
      user('<SYSTEM_MESSAGE>\nStop hook blocked '),
      user('termination: Verify the result.\n</SYSTEM_MESSAGE>'),
      thought,
      tool,
      text('Done and verified.'),
      usage(1200)
    ])
    expect(boundaryItems(events)).toHaveLength(0)
    expect(
      events.flatMap((event) =>
        event.type === 'text.delta' && event.channel === 'assistant' ? [event.text] : []
      )
    ).toEqual(['Done.', 'Done and verified.'])
    expect(
      boundaryItems(
        run(lane, [
          user(
            '<SYSTEM_MESSAGE>\n[Message] sender=task-1 content=Task finished.\n</SYSTEM_MESSAGE>'
          ),
          thought
        ])
      )
    ).toHaveLength(1)
  })

  it.each([
    ['<SYSTEM_MESSAGE> Stop hook blocked termination: Verify. </SYSTEM_MESSAGE>', 0],
    ['Stop hook blocked termination: What does this mean?', 1],
    ['Explain "Stop hook blocked termination: Verify."', 1],
    ['Please check again.', 1]
  ])('preserves the step distinction for %s before a tool', (message, count) => {
    const lane = new AcpTimelineTranslator({ sessionId: SESSION, dialect: ANTIGRAVITY_ACP_DIALECT })
    lane.openPrompt('send-1', 1)
    expect(boundaryItems(run(lane, [text('Done.'), user(message), tool]))).toHaveLength(count)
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
})
