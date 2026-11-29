import { expect, it } from 'vitest'
import { chatEndReasonOf } from './session-worker-liveness'

const death = { kind: 'exit-observed' as const, detail: 'exit 0', observedAt: 1 }

it('names why the provider of a resumable chat is not running', () => {
  expect(chatEndReasonOf({ ...death, orcaRetired: 'idle' })).toBe('idle')
  expect(chatEndReasonOf({ ...death, orcaRetired: 'account-switch' })).toBe('account-switch')
  expect(chatEndReasonOf({ ...death, orcaRetired: 'outgrown' })).toBe('outgrown')
  expect(chatEndReasonOf({ ...death, runtimeEnd: 'update' })).toBe('restart')
  expect(chatEndReasonOf({ ...death, runtimeEnd: 'quit' })).toBe('restart')
  // An unknown wire cause, or nothing recorded, proves nothing.
  expect(chatEndReasonOf({ ...death, runtimeEnd: 'meteor' })).toBe('unknown')
  expect(chatEndReasonOf(death)).toBe('unknown')
  expect(chatEndReasonOf({ ...death, orcaRetired: 'newer-build-cause' })).toBe('unknown')
  expect(chatEndReasonOf(null)).toBe('unknown')
})
