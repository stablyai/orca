import { expect, test } from 'vitest'
import { parseBitbucketMergeability } from './mergeability'

const passed = [
  {
    type: 'pullrequest_state_check',
    state: 'OPEN',
    status: 'PASSED',
    required: true,
    blocking: false
  },
  { type: 'current_user_permission_check', status: 'PASSED', required: true, blocking: false },
  {
    type: 'git_mergeability_check',
    status: 'PASSED',
    required: true,
    blocking: false,
    reason: 'clean'
  }
]

test('only explicit blocking checks block; incomplete reads never establish readiness', () => {
  const advisory = {
    type: 'standard_merge_check',
    status: 'FAILED',
    required: false,
    blocking: false,
    check: { kind: 'minimum_approvals' },
    requirement: { minimum_approvals: 2 },
    observed: { approval_count: 1 }
  }
  const result = parseBitbucketMergeability({ values: [...passed, advisory] })
  expect(result.state).toBe('clear')
  expect(result.checks[3]).toEqual({
    type: 'standard_merge_check',
    label: 'minimum approvals',
    detail: 'Required minimum approvals: 2. Current approval count: 1.',
    blocking: false,
    status: 'FAILED',
    conflicts: false
  })
  expect(
    parseBitbucketMergeability({ values: [...passed, { ...advisory, blocking: true }] }).state
  ).toBe('blocked')
  expect(parseBitbucketMergeability({ values: [passed[0]] }).state).toBe('unknown')
  expect(parseBitbucketMergeability({ values: passed, size: 4 }).state).toBe('unknown')
  expect(parseBitbucketMergeability({ values: [...passed, null] }).state).toBe('unknown')
  expect(parseBitbucketMergeability({ values: passed, next: 'unread' }).state).toBe('unknown')
  expect(parseBitbucketMergeability(null)).toEqual({
    state: 'unknown',
    complete: false,
    checks: []
  })
  const conflict = {
    type: 'git_mergeability_check',
    status: 'FAILED',
    required: true,
    blocking: true,
    reason: 'conflicts'
  }
  const partial = parseBitbucketMergeability({ values: [conflict, null] })
  expect(partial.state).toBe('blocked')
  expect(partial.complete).toBe(false)
  expect(partial.checks[0].conflicts).toBe(true)
  expect(
    parseBitbucketMergeability({
      values: [
        ...passed.slice(0, 2),
        { ...conflict, status: 'UNKNOWN', blocking: false, reason: undefined }
      ]
    }).state
  ).toBe('unknown')
})

test('contradictory or missing check details never establish readiness', () => {
  expect(
    parseBitbucketMergeability({
      values: [...passed.slice(0, 2), { ...passed[2], reason: 'conflicts' }]
    }).state
  ).toBe('unknown')
  expect(
    parseBitbucketMergeability({
      values: [
        ...passed,
        { type: 'standard_merge_check', status: 'PASSED', required: true, blocking: false }
      ]
    }).state
  ).toBe('unknown')
  expect(
    parseBitbucketMergeability({
      values: [...passed, { ...passed[0], status: 'FAILED', blocking: false }]
    }).state
  ).toBe('unknown')
  expect(
    parseBitbucketMergeability({
      values: [
        ...passed,
        { type: 'merge_queue_check', status: 'UNKNOWN', required: true, blocking: false }
      ]
    }).state
  ).toBe('unknown')
})
