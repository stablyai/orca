import { describe, expect, it } from 'vitest'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { KIMI_ACP_DIALECT } from './kimi-dialect'

const SESSION = 'session_kimi_reactive'

describe('KIMI_ACP_DIALECT reactive wakeups', () => {
  it('opens a live agent turn for follow-up text and tool updates after session/prompt resolves', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: KIMI_ACP_DIALECT
    })
    const notify = (update: Record<string, unknown>, at: number) =>
      translator.notification('session/update', { sessionId: SESSION, update }, at)

    translator.openPrompt('prompt-1', 100)
    translator.promptResult('prompt-1', { stopReason: 'end_turn' }, 200)

    // Ignored empty thoughts and passive usage updates after end_turn must not open a reactive turn.
    expect(
      notify(
        {
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: '' }
        },
        210
      )
    ).toEqual([])
    expect(notify({ sessionUpdate: 'usage_update', used: 500, size: 100_000 }, 220)).toEqual([
      expect.objectContaining({
        type: 'context.usage',
        join: { thread: SESSION }
      })
    ])
    expect(translator.agentTurnCalls()).toBeNull()

    const textEvents = notify(
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Continuing after TaskStop.' }
      },
      230
    )
    const opened = textEvents.find((event) => event.type === 'turn.open')
    expect(opened?.type).toBe('turn.open')
    const wakeTurn = opened?.type === 'turn.open' ? opened.turn : ''
    expect(wakeTurn).toMatch(/^agent:/u)
    expect(textEvents).toContainEqual(
      expect.objectContaining({
        type: 'text.delta',
        channel: 'assistant',
        text: 'Continuing after TaskStop.',
        join: { thread: SESSION, turn: wakeTurn }
      })
    )

    const toolStartEvents = notify(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_followup',
        title: 'ReadFile',
        kind: 'read',
        status: 'in_progress'
      },
      240
    )
    expect(toolStartEvents).toContainEqual(
      expect.objectContaining({
        type: 'item.open',
        item: 'tool:call_followup',
        join: expect.objectContaining({ thread: SESSION, turn: wakeTurn })
      })
    )
    expect(translator.agentTurnCalls()?.running).toBe(true)

    const toolDoneEvents = notify(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_followup',
        status: 'completed',
        rawOutput: 'ok'
      },
      250
    )
    expect(toolDoneEvents).toContainEqual(
      expect.objectContaining({
        type: 'item.close',
        item: 'tool:call_followup',
        join: expect.objectContaining({ thread: SESSION, turn: wakeTurn })
      })
    )
    expect(translator.agentTurnCalls()?.running).toBe(false)

    const ended = translator.endAgentTurn(260)
    expect(ended).toEqual([
      {
        type: 'turn.end',
        turn: wakeTurn,
        at: 260,
        state: 'completed',
        outcome: 'success'
      }
    ])
    expect(translator.agentTurnCalls()).toBeNull()
  })
})
