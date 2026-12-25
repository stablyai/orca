import { expect, it } from 'vitest'
import { usageLimitSwitchReasonForCut } from './agent-session-usage-limit-switch-reason'

it('reads a published reason only for its own turn and only when it knows the reason', () => {
  const published = { turnItemId: 'turn-1', reason: 'all-paused' }
  expect(usageLimitSwitchReasonForCut(published, 'turn-1')).toBe('all-paused')
  expect(usageLimitSwitchReasonForCut(published, 'turn-2')).toBeUndefined()
  expect(usageLimitSwitchReasonForCut(undefined, 'turn-1')).toBeUndefined()
  // A newer host may publish a reason this client has never heard of.
  expect(
    usageLimitSwitchReasonForCut({ turnItemId: 'turn-1', reason: 'later-reason' }, 'turn-1')
  ).toBeUndefined()
})
