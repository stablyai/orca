import { expect, it } from 'vitest'
import { classifyHostedReviewWriteFailure } from './hosted-review-write-failure'

const copy = { reviewLabel: 'pull request', hostName: 'GitHub' }
const classify = (message: string | null, errorCode?: string, nextCopy = copy) =>
  classifyHostedReviewWriteFailure({ message, ...(errorCode ? { errorCode } : {}) }, nextCopy)

it('maps refusals, unreachable hosts and everything else to one plain answer each', () => {
  expect(classify('Resource not accessible by integration')).toEqual({
    kind: 'permission',
    cause: "You don't have permission to change this pull request.",
    details: 'Resource not accessible by integration'
  })
  expect(classify('x', 'github.pullRequestPermissionDenied').kind).toBe('permission')
  expect(classify('HTTP 403: Must have admin rights').kind).toBe('permission')
  expect(classify('connect ECONNREFUSED 140.82.112.6:443')).toEqual({
    kind: 'network',
    cause: "Can't reach GitHub.",
    details: 'connect ECONNREFUSED 140.82.112.6:443'
  })
  expect(classify('Validation Failed')).toEqual({
    kind: 'other',
    cause: 'Validation Failed',
    details: null
  })
  expect(classify('  ')).toEqual({ kind: 'other', cause: null, details: null })
})

it('keeps retryable failures that only look like refusals', () => {
  for (const message of [
    'HTTP 403: API rate limit exceeded for user',
    'Pull request #403 is locked',
    'Branch protection permission check is still running'
  ]) {
    expect(classify(message).kind).toBe('other')
  }
  expect(classify('error: insufficient_scope').kind).toBe('permission')
})

it('shows Orca copy for coded failures without repeating it under Details', () => {
  const gitlab = { reviewLabel: 'merge request', hostName: 'GitLab' }
  expect(classify('edit this issue', 'gitlab.issuePermissionDenied', gitlab)).toEqual({
    kind: 'permission',
    cause: "You don't have permission to change this merge request.",
    details: null
  })
  expect(classify('Network error', 'networkError', gitlab)).toEqual({
    kind: 'network',
    cause: "Can't reach GitLab.",
    details: null
  })
})
