import { expect, it } from 'vitest'
import {
  shownUsageLimitSwitchReason,
  usageLimitSwitchReasonForCut,
  usageLimitUnswitchedSessions
} from './agent-session-usage-limit-switch-reason'

it('names a reason only for decisions that explain why the chat stayed', () => {
  expect(
    [
      'external_login',
      'all-paused',
      'timeout',
      'switch_failed',
      'could-not-check',
      'person_or_newer_work',
      'not_eligible',
      'source_unknown',
      'unnamed',
      'moved',
      'toString',
      undefined
    ].map(shownUsageLimitSwitchReason)
  ).toEqual([
    'external-login',
    'all-paused',
    'failed',
    'failed',
    'failed',
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined
  ])
})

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

it('lists the chats a window knows did not switch, from their statuses alone', () => {
  expect(
    usageLimitUnswitchedSessions([
      { sessionId: 'a', usageLimitSwitchReason: { turnItemId: 't1', reason: 'failed' } },
      { sessionId: 'b' },
      { sessionId: 'c', usageLimitSwitchReason: { turnItemId: 't3', reason: 'later-reason' } },
      { sessionId: 'd', usageLimitSwitchReason: { turnItemId: 't4', reason: 'external-login' } }
    ])
  ).toEqual([
    { sessionId: 'a', turnItemId: 't1', reason: 'failed' },
    { sessionId: 'd', turnItemId: 't4', reason: 'external-login' }
  ])
})
