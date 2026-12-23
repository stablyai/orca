import { expect, it } from 'vitest'
import type { SessionUpdate } from '../generated/acp-protocol.generated'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { CURSOR_ACP_DIALECT } from './cursor-dialect'

// Cursor can send its own notices as reply chunks and then end the prompt normally.
function endingOf(...chunks: (string | SessionUpdate)[]) {
  const lane = new AcpTimelineTranslator({
    sessionId: 'root',
    dialect: CURSOR_ACP_DIALECT,
    agentName: 'Cursor'
  })
  lane.openPrompt('prompt-1', 1)
  const events = [
    ...chunks.flatMap((chunk, index) => {
      const update =
        typeof chunk === 'string'
          ? { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } }
          : chunk
      return lane.notification('session/update', { sessionId: 'root', update }, index + 2)
    }),
    ...lane.promptResult('prompt-1', { stopReason: 'end_turn' }, chunks.length + 2)
  ]
  const end = events.find((event) => event.type === 'turn.end')
  const status = events.flatMap((event) =>
    event.type === 'item.update' && event.body.kind === 'status' ? [event.body] : []
  )[0]
  return { outcome: end?.type === 'turn.end' ? end.outcome : undefined, status: status?.text }
}

it('fails the turn on Cursor transport notices, including after partial execution', () => {
  const error = 'Error: RetriableError: [unavailable] upstream connect error'
  for (const notice of [error, 'Error: RetriableError: Connection stalled repeatedly']) {
    expect(endingOf(`\n\n${notice}`)).toEqual({ outcome: 'failure', status: notice })
  }
  for (const status of ['completed', 'failed'] as const) {
    const call: SessionUpdate = {
      sessionUpdate: 'tool_call',
      toolCallId: 'write',
      title: 'Write',
      status
    }
    expect(endingOf('Writing', call, `\n\n${error}`)).toEqual({ outcome: 'failure', status: error })
  }
  expect(endingOf(`\n\n${error}`, 'Recovered.')).toEqual({ outcome: 'success', status: undefined })
  expect(endingOf('Example: ', error).outcome).toBe('success')
  expect(endingOf(`\n\n${error}\n(quoted)`).outcome).toBe('success')
})

it("fails the turn on cursor-agent's billing notices, and only on them", () => {
  expect(endingOf('\n\nUpgrade your plan to continue')).toEqual({
    outcome: 'failure',
    status: 'Upgrade your plan to continue'
  })
  expect(endingOf('\n\nAdd a payment method to continue')).toEqual({
    outcome: 'failure',
    status: 'Add a payment method to continue'
  })
  // A model reply that is just the sentence lacks the notice's leading blank line.
  expect(endingOf('Upgrade your plan to continue')).toEqual({
    outcome: 'success',
    status: undefined
  })
})

it('resolves legacy version-first Claude ids with effort, thinking, and fast suffixes', () => {
  const models = [{ id: 'claude-opus-4-6', label: 'Claude Opus 4.6' }]
  const resolve = (id: string) => CURSOR_ACP_DIALECT.unlistedChatModel?.(id, models)
  expect(resolve('claude-4.6-opus-high-thinking-fast')).toEqual({
    model: 'claude-opus-4-6',
    effort: 'high',
    fastMode: 'true',
    thinking: 'true'
  })
  expect(resolve('claude-4.6-opus-max-thinking-fast')).toEqual({
    model: 'claude-opus-4-6',
    effort: 'max',
    fastMode: 'true',
    thinking: 'true'
  })
  expect(resolve('claude-4.6-opus-high-thinking')).toEqual({
    model: 'claude-opus-4-6',
    effort: 'high',
    fastMode: 'false',
    thinking: 'true'
  })
})
