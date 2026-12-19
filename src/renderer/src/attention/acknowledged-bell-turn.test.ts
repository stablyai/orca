import { expect, it } from 'vitest'
import { shouldSuppressAcknowledgedBell } from './acknowledged-bell-turn'

it('suppresses a late bell for an already acknowledged completed turn', () => {
  const entry = {
    state: 'done' as const,
    stateStartedAt: 1_000,
    stateHistory: []
  }
  expect(shouldSuppressAcknowledgedBell(entry, 1_500)).toBe(true)
  expect(shouldSuppressAcknowledgedBell(entry, 900)).toBe(false)
  expect(shouldSuppressAcknowledgedBell(entry, 0)).toBe(false)
})

it('does not suppress a bell for a newer completed turn', () => {
  const entry = {
    state: 'done' as const,
    stateStartedAt: 2_000,
    stateHistory: []
  }
  expect(shouldSuppressAcknowledgedBell(entry, 1_500)).toBe(false)
})

it('keeps a bell while the agent is working', () => {
  const entry = {
    state: 'working' as const,
    stateStartedAt: 1_000,
    stateHistory: []
  }
  expect(shouldSuppressAcknowledgedBell(entry, 1_500)).toBe(false)
})

it('does not treat a session boundary as a completed turn', () => {
  const entry = {
    state: 'done' as const,
    stateStartedAt: 1_000,
    sessionBoundary: true as const,
    stateHistory: []
  }
  expect(shouldSuppressAcknowledgedBell(entry, 1_500)).toBe(false)
})
