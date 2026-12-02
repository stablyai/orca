import { expect, it } from 'vitest'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { CURSOR_ACP_DIALECT } from './cursor-dialect'
import { cursorQuotaReplyFailure, resetCursorReplyPrefixesForTests } from './cursor-reply-prefix'

// cursor-agent's ACP server sends a billing refusal as a reply chunk, then ends the prompt normally.
function endingOf(text: string) {
  const lane = new AcpTimelineTranslator({
    sessionId: 'root',
    dialect: CURSOR_ACP_DIALECT,
    agentName: 'Cursor'
  })
  lane.openPrompt('prompt-1', 1)
  const update = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
  const events = [
    ...lane.notification('session/update', { sessionId: 'root', update }, 2),
    ...lane.promptResult('prompt-1', { stopReason: 'end_turn' }, 3)
  ]
  const end = events.find((event) => event.type === 'turn.end')
  const status = events.flatMap((event) =>
    event.type === 'item.update' && event.body.kind === 'status' ? [event.body] : []
  )[0]
  return { outcome: end?.type === 'turn.end' ? end.outcome : undefined, status: status?.text }
}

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
  expect(endingOf('You have hit your usage limit')).toMatchObject({ outcome: 'failure' })
  expect(endingOf('The notes say you have hit your usage limit')).toEqual({
    outcome: 'success',
    status: undefined
  })
})

it('fails a quota sentence split across chunks, and not one that only starts a later chunk', () => {
  const split = new AcpTimelineTranslator({
    sessionId: 'root',
    dialect: CURSOR_ACP_DIALECT,
    agentName: 'Cursor'
  })
  split.openPrompt('prompt-1', 1)
  const chunk = (text: string) =>
    split.notification(
      'session/update',
      {
        sessionId: 'root',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
      },
      2
    )
  expect(chunk('You have hit your ').some((event) => event.type === 'turn.end')).toBe(false)
  const failed = [
    ...chunk('usage limit'),
    ...split.promptResult('prompt-1', { stopReason: 'end_turn' }, 3)
  ]
  expect(failed.find((event) => event.type === 'turn.end')).toMatchObject({ outcome: 'failure' })

  const quoted = new AcpTimelineTranslator({
    sessionId: 'root',
    dialect: CURSOR_ACP_DIALECT,
    agentName: 'Cursor'
  })
  quoted.openPrompt('prompt-2', 1)
  const quote = (text: string) =>
    quoted.notification(
      'session/update',
      {
        sessionId: 'root',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
      },
      2
    )
  quote('The notes say ')
  const kept = [
    ...quote('You have hit your usage limit'),
    ...quoted.promptResult('prompt-2', { stopReason: 'end_turn' }, 3)
  ]
  expect(kept.find((event) => event.type === 'turn.end')).toMatchObject({ outcome: 'success' })
})

function quotaChunk(sessionId: string, text: string, replay = false) {
  return {
    sessionId,
    ...(replay ? { _meta: { isReplay: true } } : {}),
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
  }
}

it('drops a reply prefix when its translator is disposed', () => {
  resetCursorReplyPrefixesForTests()
  const lane = new AcpTimelineTranslator({
    sessionId: 'root',
    dialect: CURSOR_ACP_DIALECT,
    agentName: 'Cursor'
  })
  lane.openPrompt('prompt-1', 1)
  lane.notification('session/update', quotaChunk('root', 'You have hit your '), 2)
  lane.dispose()
  const failure = cursorQuotaReplyFailure(
    'root',
    'session/update',
    quotaChunk('root', 'usage limit')
  )
  expect(failure).toBeUndefined()
  resetCursorReplyPrefixesForTests()
})

it('does not let another session evict a reply that can still be a quota sentence', () => {
  resetCursorReplyPrefixesForTests()
  const chunk = (sessionId: string, text: string) =>
    cursorQuotaReplyFailure(sessionId, 'session/update', quotaChunk(sessionId, text))
  expect(chunk('live', 'You have hit your ')).toBeUndefined()
  for (let index = 0; index < 70; index += 1) {
    chunk(`other-${index}`, 'x')
  }
  const failure = chunk('live', 'usage limit')
  expect(failure?.disposition === 'map' && failure.failure?.stopReason).toBe('rate_limit')
  resetCursorReplyPrefixesForTests()
})

it('does not treat a later chunk as the opening after the reply already diverged', () => {
  resetCursorReplyPrefixesForTests()
  const chunk = (sessionId: string, text: string) =>
    cursorQuotaReplyFailure(sessionId, 'session/update', quotaChunk(sessionId, text))
  expect(chunk('live', 'The notes say ')).toBeUndefined()
  for (let index = 0; index < 70; index += 1) {
    chunk(`other-${index}`, 'x')
  }
  expect(chunk('live', 'You have hit your usage limit')).toBeUndefined()
  resetCursorReplyPrefixesForTests()
})

it('ignores late chunks from a settled prompt when classifying the next reply', () => {
  resetCursorReplyPrefixesForTests()
  const lane = new AcpTimelineTranslator({
    sessionId: 'root',
    dialect: CURSOR_ACP_DIALECT,
    agentName: 'Cursor'
  })
  lane.openPrompt('prompt-1', 1)
  lane.notification('session/update', quotaChunk('root', 'Normal answer'), 2)
  lane.promptResult('prompt-1', { stopReason: 'end_turn' }, 3)
  // Late chunk arriving after prompt-1 settled must not seed prompt-2's prefix.
  lane.notification('session/update', quotaChunk('root', 'Stray trailing chunk'), 4)
  lane.openPrompt('prompt-2', 5)
  const events = [
    ...lane.notification('session/update', quotaChunk('root', 'You have hit your usage limit'), 6),
    ...lane.promptResult('prompt-2', { stopReason: 'end_turn' }, 7)
  ]
  const ending = events.find((event) => event.type === 'turn.end')
  expect(ending?.type === 'turn.end' ? ending.outcome : undefined).toBe('failure')
  resetCursorReplyPrefixesForTests()
})

it('keeps a child chunk out of the parent quota prefix', () => {
  const lane = new AcpTimelineTranslator({
    sessionId: 'root',
    dialect: CURSOR_ACP_DIALECT,
    agentName: 'Cursor'
  })
  lane.openPrompt('prompt-1', 1)
  const send = (params: unknown) => lane.notification('session/update', params, 2)
  send(quotaChunk('child', 'The notes say '))
  const failed = [
    ...send(quotaChunk('root', 'You have hit your usage limit')),
    ...lane.promptResult('prompt-1', { stopReason: 'end_turn' }, 3)
  ]
  expect(failed.find((event) => event.type === 'turn.end')).toMatchObject({ outcome: 'failure' })
})

it('does not let replayed quota text fail the next live reply', () => {
  const lane = new AcpTimelineTranslator({
    sessionId: 'root',
    dialect: CURSOR_ACP_DIALECT,
    agentName: 'Cursor'
  })
  lane.openPrompt('prompt-1', 1)
  const send = (params: unknown) => lane.notification('session/update', params, 2)
  send(quotaChunk('root', 'You have hit your usage limit', true))
  const kept = [
    ...send(quotaChunk('root', 'Hello')),
    ...lane.promptResult('prompt-1', { stopReason: 'end_turn' }, 3)
  ]
  expect(kept.find((event) => event.type === 'turn.end')).toMatchObject({ outcome: 'success' })
})

it('does not finish a quota sentence from text seen while history was loading', () => {
  const lane = new AcpTimelineTranslator({
    sessionId: 'root',
    dialect: CURSOR_ACP_DIALECT,
    agentName: 'Cursor'
  })
  lane.beginLoad()
  lane.notification('session/update', quotaChunk('root', 'You have hit your '), 1)
  lane.finishLoad()
  const events = lane.notification('session/update', quotaChunk('root', 'usage limit'), 2)
  expect(JSON.stringify(events)).not.toContain('You have hit your usage limit')
})
