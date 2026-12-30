import { expect, it } from 'vitest'
import { TerminalRunFactsRegister } from './terminal-run-facts'

it('refuses typing once a close is settled, and no close settled before later typing', () => {
  const facts = new TerminalRunFactsRegister()
  facts.recordInput('pty', 'driving', 'first words')
  facts.recordInput('pty', 'driving', ' and late cargo')
  expect(facts.claimClose('pty', 1, 0)).toBe(false)
  expect(facts.refusesInput('pty', 'driving', 1)).toBe(false)
  expect(facts.claimClose('pty', 2, 0)).toBe(true)
  expect(facts.refusesInput('pty', 'driving', 1)).toBe(true)
  facts.releaseClose('pty')
  expect(facts.refusesInput('pty', 'driving', 1)).toBe(false)
  expect(facts.claimClose('pty', 2, 0)).toBe(true)
  // A close that never came gives the terminal back.
  expect(facts.refusesInput('pty', 'driving', 60_000)).toBe(false)
})
