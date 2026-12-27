import { expect, it, vi } from 'vitest'
import { withClaudeReplaySettlements } from './claude-replay-turn-resolution'
import * as content from '../journal/claude-internal-message-content'
import { openClaudeSessionHarness } from '../journal/claude-steer-handoff.test-support'

// #80611 scheduled a held-send scan for every ordinary Claude stream frame.
it('leaves held sends alone when publication has no settlements', () => {
  let checks = 0
  const session = {
    dispatchWaiters: [],
    noteHeldSendsMoved: () => {
      checks++
    }
  }
  withClaudeReplaySettlements(
    session,
    [],
    () => {},
    () => {}
  )
  expect(checks).toBe(0)
})

// #23431: check command ownership at turn boundaries, never for each streaming delta.
it('checks which inputs a result answers once per root result', async () => {
  vi.useFakeTimers()
  try {
    const answers = vi.spyOn(content, 'claudeTurnEndAnswers')
    for (const count of [300, 3000, 30000]) {
      const h = openClaudeSessionHarness()
      await h.startSession()
      answers.mockClear()
      const delta = {
        type: 'stream_event',
        event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'x' } }
      }
      for (let i = 0; i < count; i++) {
        h.emit(i, delta)
      }
      h.emit(count, { type: 'result', uuid: 'end', subtype: 'success' })
      expect(answers).toHaveBeenCalledTimes(1)
    }
  } finally {
    vi.restoreAllMocks()
    vi.useRealTimers()
  }
})
