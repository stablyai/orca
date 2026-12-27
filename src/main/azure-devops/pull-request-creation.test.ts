import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'

vi.mock('./repository-ref', () => ({
  getAzureDevOpsRepoRef: vi.fn(async () => ({
    organization: 'org',
    project: 'proj',
    repo: 'repo',
    apiBaseUrl: 'https://dev.azure.com/org/proj/_apis'
  }))
}))

vi.mock('./repository-lookup', () => ({
  getRepository: vi.fn(async () => ({ id: 'repo-id', defaultBranch: 'refs/heads/main' }))
}))

vi.mock('./client', () => ({
  getAzureDevOpsPullRequestForBranch: vi.fn(async () => null)
}))

import { createAzureDevOpsPullRequest } from './pull-request-creation'

afterEach(() => {
  setMainHttpClient(null)
  vi.unstubAllEnvs()
})

describe('createAzureDevOpsPullRequest error classification', () => {
  it('does not misclassify HTTP 409 for a branch named authentication as auth_required', async () => {
    vi.stubEnv('ORCA_AZURE_DEVOPS_TOKEN', 'pat-token')
    setMainHttpClient({
      proxySession: () => null,
      fetch: async () =>
        Response.json(
          {
            message:
              'TF401179: An active pull request for the source and target branch refs/heads/feat/authentication already exists.'
          },
          { status: 409 }
        )
    })

    const result = await createAzureDevOpsPullRequest(
      '/repo',
      { provider: 'azure-devops', base: 'main', head: 'feat/authentication', title: 'Auth fix' },
      'local'
    )

    expect(result).toMatchObject({ ok: false, code: 'already_exists' })
  })
})
