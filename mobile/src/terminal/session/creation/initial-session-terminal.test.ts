import { expect, it } from 'vitest'
import { shouldCreateRequestedSessionTerminal } from './initial-session-terminal'

const ready = { connected: true, tabsLoaded: true, createInFlight: false }

it('opens one shell per Open terminal request, beside existing tabs, never twice', () => {
  expect(
    shouldCreateRequestedSessionTerminal({ ...ready, request: 'a', appliedRequest: null })
  ).toBe(true)
  expect(
    shouldCreateRequestedSessionTerminal({ ...ready, request: 'a', appliedRequest: 'a' })
  ).toBe(false)
  expect(
    shouldCreateRequestedSessionTerminal({ ...ready, request: 'b', appliedRequest: 'a' })
  ).toBe(true)
  expect(
    shouldCreateRequestedSessionTerminal({ ...ready, request: null, appliedRequest: null })
  ).toBe(false)
  expect(
    shouldCreateRequestedSessionTerminal({
      ...ready,
      createInFlight: true,
      request: 'a',
      appliedRequest: null
    })
  ).toBe(false)
  // Held while offline or loading, so the shell still opens once the host is back.
  expect(
    shouldCreateRequestedSessionTerminal({
      ...ready,
      connected: false,
      request: 'a',
      appliedRequest: null
    })
  ).toBe(false)
  expect(
    shouldCreateRequestedSessionTerminal({
      ...ready,
      tabsLoaded: false,
      request: 'a',
      appliedRequest: null
    })
  ).toBe(false)
})
