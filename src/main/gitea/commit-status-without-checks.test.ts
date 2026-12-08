import { describe, expect, it } from 'vitest'
import { deriveGiteaCommitStatus } from './pull-request-mappers'

describe('deriveGiteaCommitStatus', () => {
  it('reports no checks for a commit without statuses even when Gitea says pending', () => {
    expect(deriveGiteaCommitStatus({ state: 'pending', statuses: null })).toBe('neutral')
    expect(
      deriveGiteaCommitStatus({
        state: 'pending',
        statuses: [{ status: 'pending' }]
      })
    ).toBe('pending')
  })
})
