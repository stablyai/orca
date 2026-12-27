import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'

vi.mock('./repository-ref', () => ({
  getBitbucketRepoRef: vi.fn(async () => ({
    workspace: 'team',
    repoSlug: 'repo',
    apiBaseUrl: 'https://api.bitbucket.org/2.0'
  }))
}))

vi.mock('./resolve-auth', () => ({
  resolveBitbucketAuthConfig: vi.fn(async () => ({
    baseUrl: 'https://api.bitbucket.org/2.0',
    accessToken: 'bb-token',
    email: null,
    apiToken: null
  }))
}))

vi.mock('./client', () => ({
  getBitbucketPullRequestForBranch: vi.fn(async () => null)
}))

import { createBitbucketPullRequest } from './pull-request-creation'

afterEach(() => {
  setMainHttpClient(null)
})

describe('createBitbucketPullRequest error classification', () => {
  it('does not misclassify HTTP 400 mentioning a branch named unauthorized as auth_required', async () => {
    setMainHttpClient({
      proxySession: () => null,
      fetch: async () =>
        Response.json(
          {
            error: {
              message: 'There is already a pull request open for branch fix/unauthorized into main.'
            }
          },
          { status: 400 }
        )
    })

    const result = await createBitbucketPullRequest(
      '/repo',
      { provider: 'bitbucket', base: 'main', head: 'fix/unauthorized', title: 'Fix' },
      'local'
    )

    expect(result).toMatchObject({ ok: false, code: 'already_exists' })
  })
})
