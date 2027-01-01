import { expect, it } from 'vitest'
import { TerminalRunFactsRegister } from './terminal-run-facts'

it('treats pointer input after setup navigation as later launch input', () => {
  const facts = new TerminalRunFactsRegister()
  facts.recordInput('pane', 'driving', '\r', 100, true)
  expect(facts.hasGjcLaunchInput('pane', null)).toBe(false)
  facts.recordInput('pane', 'driving', '\x1b[<0;1;1M', 110, false)
  expect(facts.hasGjcLaunchInput('pane', null)).toBe(true)
})
