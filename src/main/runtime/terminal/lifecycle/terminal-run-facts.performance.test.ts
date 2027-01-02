import { expect, it } from 'vitest'
import { TerminalRunFactsRegister } from './terminal-run-facts'

// #104238: every key a person types passes here, and the question lookup joins hook rows and titles.
it.each([100, 1000])('looks for an open question twice in a prompt of %i keys', (keys) => {
  const facts = new TerminalRunFactsRegister()
  let lookups = 0
  facts.questionOpenedAt = () => {
    lookups += 1
    return null
  }
  for (let at = 1; at <= keys; at += 1) {
    facts.recordInput('pty', 'driving', 'n', at)
  }
  facts.recordInput('pty', 'driving', '\r', keys + 1)
  expect(lookups).toBe(2)
})
