import { expect, it } from 'vitest'
import { TerminalRunFactsRegister } from './terminal-run-facts'

const typedTwice = () => {
  const facts = new TerminalRunFactsRegister()
  facts.recordInput('pty', 'driving', 'first words')
  facts.recordInput('pty', 'driving', ' and late cargo')
  return facts
}

it('refuses typing while one attempt holds the terminal, and keeps it held when another gives up', () => {
  const facts = typedTwice()
  expect(facts.claimClose('pty', { id: 'desk', typed: 1 }, 0)).toBe(false)
  expect(facts.refusesInput('pty', 'driving', 1)).toBe(false)
  expect(facts.claimClose('pty', { id: 'desk', typed: 2 }, 0)).toBe(true)
  expect(facts.claimClose('pty', { id: 'phone', typed: 2 }, 1)).toBe(false)
  facts.releaseClose('pty', 'phone')
  expect(facts.refusesInput('pty', 'driving', 1)).toBe(true)
  facts.releaseClose('pty', 'desk')
  expect(facts.refusesInput('pty', 'driving', 1)).toBe(false)
})

it('stops a terminal only for the attempt that still holds it, at the count it holds', () => {
  const facts = typedTwice()
  const desk = { id: 'desk', typed: 2 }
  expect(facts.claimClose('pty', desk, 0)).toBe(true)
  expect(facts.commitClose('pty', { id: 'phone', typed: 2 }, 1)).toBe(false)
  // The attempt lapsed, so the terminal took typing again.
  expect(facts.refusesInput('pty', 'driving', 3_454)).toBe(false)
  facts.recordInput('pty', 'driving', ' late-after-expiry')
  expect(facts.commitClose('pty', desk, 3_454)).toBe(false)
  expect(facts.commitClose('pty', desk, 1)).toBe(false)
  expect(facts.claimClose('pty', { id: 'desk', typed: 3 }, 3_454)).toBe(true)
  expect(facts.commitClose('pty', { id: 'desk', typed: 3 }, 3_455)).toBe(true)
  expect(facts.refusesInput('pty', 'driving', 60_000)).toBe(true)
})
