import { expect, it } from 'vitest'
import { providerStopOf } from './session-worker-liveness'

const death = { kind: 'exit-observed' as const, detail: 'exit 0', observedAt: 1 }

it('names why the provider of a resumable chat is not running', () => {
  expect(providerStopOf({ ...death, orcaRetired: 'idle' })).toBe('idle')
  expect(providerStopOf({ ...death, orcaRetired: 'account-switch' })).toBe('account-switch')
  expect(providerStopOf({ ...death, orcaRetired: 'outgrown' })).toBe('outgrown')
  expect(providerStopOf({ ...death, runtimeEnd: 'update' })).toBe('restart')
  expect(providerStopOf({ ...death, runtimeEnd: 'quit' })).toBe('restart')
  // An unknown wire cause, or nothing recorded, proves nothing.
  expect(providerStopOf({ ...death, runtimeEnd: 'meteor' })).toBe('unknown')
  expect(providerStopOf(death)).toBe('unknown')
  expect(providerStopOf({ ...death, orcaRetired: 'newer-build-cause' })).toBe('unknown')
  expect(providerStopOf(null)).toBe('unknown')
})
