import { describe, expect, it } from 'vitest'
import { deriveBitbucketBuildStatus, summarizeBitbucketBuildStatuses } from './pull-request-mappers'

describe('Bitbucket build status rollup', () => {
  it('keeps a green Bitbucket PR as success when a neutral status is also present', () => {
    const statuses = [{ state: 'SUCCESSFUL' }, { state: 'SKIPPED' }]

    expect(deriveBitbucketBuildStatus(statuses)).toBe('success')
    expect(summarizeBitbucketBuildStatuses(statuses)).toEqual({
      state: 'success',
      total: 2,
      passed: 1,
      failed: 0,
      cancelled: 0,
      pending: 0,
      neutral: 1
    })

    // Failure and pending still outrank success; neutral-only stays neutral; empty stays neutral/none.
    expect(deriveBitbucketBuildStatus([{ state: 'SUCCESSFUL' }, { state: 'STOPPED' }])).toBe(
      'failure'
    )
    expect(deriveBitbucketBuildStatus([{ state: 'SUCCESSFUL' }, { state: 'INPROGRESS' }])).toBe(
      'pending'
    )
    expect(deriveBitbucketBuildStatus([{ state: 'UNKNOWN' }])).toBe('neutral')
    expect(deriveBitbucketBuildStatus([])).toBe('neutral')
    expect(summarizeBitbucketBuildStatuses([]).state).toBe('none')
  })
})
