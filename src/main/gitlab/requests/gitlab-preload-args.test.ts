import { describe, expect, it } from 'vitest'
import { gitLabIssueSearchQueryError } from './gitlab-preload-args'

describe('gitLabIssueSearchQueryError', () => {
  it('rejects a nonblank query over 2048 UTF-8 bytes and nothing else', () => {
    expect(gitLabIssueSearchQueryError(`${'€'.repeat(682)}abc`)?.type).toBe('validation_error')
    expect(gitLabIssueSearchQueryError(` ${'€'.repeat(682)}ab `)).toBeUndefined()
    expect(gitLabIssueSearchQueryError(' '.repeat(5000))).toBeUndefined()
  })
})
