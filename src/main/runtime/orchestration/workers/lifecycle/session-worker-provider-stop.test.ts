import { expect, it } from 'vitest'
import { chatEndReasonOf, launchAccountOf } from './session-worker-liveness'

const death = { kind: 'exit-observed' as const, detail: 'exit 0', observedAt: 1 }

it('names why the provider of a resumable chat is not running', () => {
  expect(chatEndReasonOf({ ...death, orcaRetired: 'idle' })).toBe('idle')
  expect(chatEndReasonOf({ ...death, orcaRetired: 'account-switch' })).toBe('account-switch')
  expect(chatEndReasonOf({ ...death, orcaRetired: 'outgrown' })).toBe('outgrown')
  // Orca's own quit or update, recorded by the runtime that stopped it.
  expect(chatEndReasonOf({ ...death, orcaRetired: 'restart' })).toBe('restart')
  expect(chatEndReasonOf({ ...death, runtimeEnd: 'update' })).toBe('restart')
  expect(chatEndReasonOf({ ...death, runtimeEnd: 'quit' })).toBe('restart')
  // An unknown wire cause, or nothing recorded, proves nothing.
  expect(chatEndReasonOf({ ...death, runtimeEnd: 'meteor' })).toBe('unknown')
  expect(chatEndReasonOf(death)).toBe('unknown')
  expect(chatEndReasonOf({ ...death, orcaRetired: 'newer-build-cause' })).toBe('unknown')
  expect(chatEndReasonOf(null)).toBe('unknown')
})

it('keeps an unknown account comparison unknown', () => {
  expect(launchAccountOf({ accountChanged: true })).toBe('changed')
  expect(launchAccountOf({ accountChanged: false })).toBe('same')
  expect(launchAccountOf({})).toBe('unknown')
  expect(launchAccountOf(undefined)).toBe('unknown')
  expect(launchAccountOf({ accountChanged: 'yes' })).toBe('unknown')
})
