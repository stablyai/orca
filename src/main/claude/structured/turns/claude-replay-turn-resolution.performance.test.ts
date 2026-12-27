import { expect, it } from 'vitest'
import { withClaudeReplaySettlements } from './claude-replay-turn-resolution'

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
