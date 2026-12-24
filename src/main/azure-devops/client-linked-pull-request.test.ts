import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import type * as RepositoryRef from './repository-ref'
import { _resetAzureDevOpsApiVersionCache } from './azure-devops-api-request'

vi.mock('./repository-ref', async (importOriginal) => ({
  ...(await importOriginal<typeof RepositoryRef>()),
  getAzureDevOpsRepoRef: async () => ({
    host: 'dev.azure.com',
    project: 'proj',
    repository: 'repo',
    apiBaseUrl: 'https://dev.azure.com/org/proj',
    webBaseUrl: 'https://dev.azure.com/org/proj/_git/repo'
  })
}))

import { getAzureDevOpsPullRequestForBranchOrThrow } from './client'

function serve(
  statuses: { list: number; linked: number },
  branchPullRequests: object[] = []
): void {
  setMainHttpClient({
    fetch: vi.fn(async (target: string | URL) => {
      const url = new URL(target)
      const json = (status: number, body: unknown): Response =>
        new Response(JSON.stringify(body), { status })
      if (url.pathname.endsWith('/repositories/repo')) {
        return json(200, { id: 'repo-id' })
      }
      if (url.pathname.endsWith('/pullRequests')) {
        return json(statuses.list, { value: branchPullRequests })
      }
      if (url.pathname.endsWith('/pullRequests/42/commits')) {
        return json(200, { value: [{ commitId: 'a'.repeat(40) }] })
      }
      return json(
        statuses.linked,
        statuses.linked === 200
          ? { pullRequestId: 7, status: 'active', title: 'Linked PR' }
          : { message: 'TF401180: The requested pull request was not found.' }
      )
    }),
    proxySession: () => null
  })
}

describe('getAzureDevOpsPullRequestForBranchOrThrow with a stored linked PR', () => {
  beforeEach(() => {
    _resetAzureDevOpsApiVersionCache()
  })
  afterEach(() => {
    setMainHttpClient(null)
  })

  it('reads a 404 for the linked PR as no PR, but not other failures', async () => {
    const lookup = () => getAzureDevOpsPullRequestForBranchOrThrow('/repo', 'feature/x', 7)
    serve({ list: 200, linked: 404 })
    await expect(lookup()).resolves.toBeNull()
    serve({ list: 200, linked: 500 })
    await expect(lookup()).rejects.toThrow('HTTP 500')
    serve({ list: 404, linked: 404 })
    await expect(lookup()).rejects.toThrow('HTTP 404')
  })

  it('skips an unrelated completed PR of a reused branch, whether or not the linked PR exists', async () => {
    const lookup = () =>
      getAzureDevOpsPullRequestForBranchOrThrow('/repo', 'feature/x', 7, null, {
        currentHeadOid: 'b'.repeat(40)
      })
    const completed = {
      pullRequestId: 42,
      status: 'completed',
      title: 'Old merged PR on reused branch',
      sourceRefName: 'refs/heads/feature/x',
      targetRefName: 'refs/heads/main',
      lastMergeSourceCommit: { commitId: 'a'.repeat(40) }
    }
    serve({ list: 200, linked: 404 }, [completed])
    await expect(lookup()).resolves.toBeNull()
    serve({ list: 200, linked: 200 }, [completed])
    await expect(lookup()).resolves.toMatchObject({ number: 7, state: 'open' })
  })
})
