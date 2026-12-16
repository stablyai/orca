import { expect, it } from 'vitest'
import { classifyHostedReviewWriteFailure } from './hosted-review-write-failure'

const copy = { reviewLabel: 'pull request', hostName: 'GitHub' }

it('maps refusals, unreachable hosts and everything else to one plain answer each', () => {
  expect(
    classifyHostedReviewWriteFailure({ message: 'Resource not accessible by integration' }, copy)
  ).toEqual({
    kind: 'permission',
    cause: "You don't have permission to change this pull request.",
    details: 'Resource not accessible by integration'
  })
  expect(
    classifyHostedReviewWriteFailure(
      { message: 'x', errorCode: 'github.pullRequestPermissionDenied' },
      copy
    ).kind
  ).toBe('permission')
  expect(
    classifyHostedReviewWriteFailure({ message: 'HTTP 403: Must have admin rights' }, copy).kind
  ).toBe('permission')
  expect(
    classifyHostedReviewWriteFailure({ message: 'connect ECONNREFUSED 140.82.112.6:443' }, copy)
  ).toEqual({
    kind: 'network',
    cause: "Can't reach GitHub.",
    details: 'connect ECONNREFUSED 140.82.112.6:443'
  })
  expect(classifyHostedReviewWriteFailure({ message: 'Validation Failed' }, copy)).toEqual({
    kind: 'other',
    cause: null,
    details: 'Validation Failed'
  })
  expect(classifyHostedReviewWriteFailure({ message: '  ' }, copy)).toEqual({
    kind: 'other',
    cause: null,
    details: null
  })
})
