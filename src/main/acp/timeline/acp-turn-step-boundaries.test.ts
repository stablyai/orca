import { describe, expect, it } from 'vitest'
import { isAgentSessionReplyBoundaryFrame } from '#shared/agent-session/journal/agent-session-reply-boundary'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { GAJAE_CODE_ACP_DIALECT } from '../../gajae-code/gajae-code-acp-dialect'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import { AcpTimelineTranslator } from './acp-timeline-translator'

const SESSION = 'agy-session-1'

const update = (body: Record<string, unknown>) => ({ sessionId: SESSION, update: body })
const text = (value: string) =>
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } })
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

describe('AcpTurnStepBoundaries (GJC turns started inside one Orca turn)', () => {
  const phase = (gjcPhase: 'idle' | 'working') =>
    update({ sessionUpdate: 'session_info_update', _meta: { gjcPhase } })
  /** The text each message row ends up with, in order. */
  const replies = (frames: readonly unknown[]) => {
    const translator = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: GAJAE_CODE_ACP_DIALECT
    })
    translator.openPrompt('send-1', 1)
    const rows: string[] = ['']
    for (const event of run(translator, frames)) {
      if (event.type === 'text.close') {
        rows.push('')
      } else if (event.type === 'text.delta' && event.channel === 'assistant') {
        rows[rows.length - 1] += event.text
      }
    }
    return rows.filter(Boolean)
  }

  it('starts a new reply when the next turn follows idle with working', () => {
    expect(
      replies([
        phase('working'),
        text('continuation 1 '),
        text('done.'),
        phase('idle'),
        phase('working'),
        text('continuation 2 done.'),
        phase('idle'),
        phase('working'),
        call('c1', 'bash'),
        callDone('c1', 'bash'),
        text('continuation 3 done.')
      ])
    ).toEqual(['continuation 1 done.', 'continuation 2 done.', 'continuation 3 done.'])
  })

  const started = update({
    sessionUpdate: 'session_info_update',
    updatedAt: '2026-01-01T00:00:00Z',
    _meta: { gjcPhase: 'working' }
  })
  const echo = update({
    sessionUpdate: 'user_message_chunk',
    content: { type: 'text', text: 'mine' }
  })

  it('splits a next turn that follows a sent message at once, with no idle between', () => {
    expect(replies([text('continuation done.'), echo, started, text('REPLY')])).toEqual([
      'continuation done.',
      'REPLY'
    ])
    // The prompt's own start, reported after its first words, splits nothing.
    expect(replies([text('one '), started, text('reply.')])).toEqual(['one reply.'])
  })

  it('splits turns the agent starts by itself back to back', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: GAJAE_CODE_ACP_DIALECT
    })
    const events = run(translator, [
      text('continuation 1 done.'),
      started,
      text('continuation 2 done.')
    ])
    expect(boundaryItems(events)).toHaveLength(1)
  })

  it.each([
    [
      'thought',
      update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } })
    ],
    ['tool', call('c-resume', 'bash')]
  ])('clears a tentative reply end when %s output resumes before working', (_name, resumed) => {
    expect(
      replies([
        phase('working'),
        text('one '),
        echo,
        phase('idle'),
        resumed,
        phase('working'),
        text('still.')
      ])
    ).toEqual(['one still.'])
  })

  it('keeps one reply whole across repeated working reports and a refused send', () => {
    expect(
      replies([
        phase('working'),
        text('one '),
        phase('working'),
        text('whole '),
        // A refused prompt echoes and reports idle while the reply goes on.
        update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'busy' } }),
        phase('idle'),
        text('reply '),
        phase('working'),
        text('still.')
      ])
    ).toEqual(['one whole reply still.'])
  })
})
