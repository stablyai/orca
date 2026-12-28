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
    cause: 'Validation Failed',
    details: null
  })
  expect(classifyHostedReviewWriteFailure({ message: '  ' }, copy)).toEqual({
    kind: 'other',
    cause: null,
    details: null
  })
})

it('keeps retryable failures that only look like refusals', () => {
  for (const message of [
    'HTTP 403: API rate limit exceeded for user',
    'Pull request #403 is locked',
    'Branch protection permission check is still running'
  ]) {
    expect(classifyHostedReviewWriteFailure({ message }, copy).kind).toBe('other')
  }
  expect(
    classifyHostedReviewWriteFailure({ message: 'error: insufficient_scope' }, copy).kind
  ).toBe('permission')
})

it('shows Orca copy for coded failures without repeating it under Details', () => {
  const gitlab = { reviewLabel: 'merge request', hostName: 'GitLab' }
  expect(
    classifyHostedReviewWriteFailure(
      { message: 'edit this issue', errorCode: 'gitlab.issuePermissionDenied' },
      gitlab
    )
  ).toEqual({
    kind: 'permission',
    cause: "You don't have permission to change this merge request.",
    details: null
  })
  expect(
    classifyHostedReviewWriteFailure(
      { message: 'Network error', errorCode: 'networkError' },
      gitlab
    )
  ).toEqual({ kind: 'network', cause: "Can't reach GitLab.", details: null })
})
