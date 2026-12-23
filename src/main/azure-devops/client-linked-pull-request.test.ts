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

function serve(statuses: { list: number; linked: number }): void {
  setMainHttpClient({
    fetch: vi.fn(async (target: string | URL) => {
      const url = new URL(target)
      const json = (status: number, body: unknown): Response =>
        new Response(JSON.stringify(body), { status })
      if (url.pathname.endsWith('/repositories/repo')) {
        return json(200, { id: 'repo-id' })
      }
      if (url.pathname.endsWith('/pullRequests')) {
        return json(statuses.list, { value: [] })
      }
      return json(statuses.linked, {
        message: 'TF401180: The requested pull request was not found.'
      })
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

  it('still checks staleness for an unrelated completed PR when a different linked PR is missing', async () => {
    setMainHttpClient({
      fetch: vi.fn(async (target: string | URL) => {
        const url = new URL(target)
        const json = (status: number, body: unknown): Response =>
          new Response(JSON.stringify(body), { status })
        if (url.pathname.endsWith('/repositories/repo')) {
          return json(200, { id: 'repo-id' })
        }
        if (url.pathname.endsWith('/pullRequests')) {
          return json(200, {
            value: [
              {
                pullRequestId: 42,
                status: 'completed',
                title: 'Old merged PR on reused branch',
                sourceRefName: 'refs/heads/feature/x',
                targetRefName: 'refs/heads/main',
                lastMergeSourceCommit: { commitId: 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111' }
              }
            ]
          })
        }
        if (url.pathname.endsWith('/pullRequests/42/commits')) {
          return json(200, {
            value: [{ commitId: 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111' }]
          })
        }
        return json(404, {
          message: 'TF401180: The requested pull request was not found.'
        })
      }),
      proxySession: () => null
    })

    await expect(
      getAzureDevOpsPullRequestForBranchOrThrow('/repo', 'feature/x', 7, null, {
        currentHeadOid: 'bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222'
      })
    ).resolves.toBeNull()
  })
})
