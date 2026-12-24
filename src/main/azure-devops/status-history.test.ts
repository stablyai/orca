import { afterEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'

vi.mock('./repository-ref', () => ({
  getAzureDevOpsRepoRef: async () => ({
    host: 'dev.azure.com',
    project: 'project',
    repository: 'repo',
    apiBaseUrl: 'https://dev.azure.com/org/project',
    webBaseUrl: 'https://dev.azure.com/org/project/_git/repo'
  })
}))

import { getAzureDevOpsPullRequest } from './client'

afterEach(() => {
  setMainHttpClient(null)
  vi.unstubAllEnvs()
})

type PostedStatus = { id?: number; state: string; context: { genre: string; name: string } }

const status = (id: number, state: string, genre: string, name: string): PostedStatus => ({
  id,
  state,
  context: { genre, name }
})

function serveStatuses({
  pullRequest = [],
  commit = [],
  latestCommit = [],
  continuationToken
}: {
  pullRequest?: PostedStatus[]
  commit?: PostedStatus[]
  latestCommit?: PostedStatus[]
  continuationToken?: string
}): void {
  vi.stubEnv('ORCA_AZURE_DEVOPS_API_BASE_URL', '')
  setMainHttpClient({
    fetch: async (input: string | URL) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/pullRequests/1/statuses')) {
        return Response.json(
          { value: pullRequest },
          continuationToken
            ? { headers: { 'x-ms-continuationtoken': continuationToken } }
            : undefined
        )
      }
      if (url.pathname.endsWith('/commits/head/statuses')) {
        return Response.json({
          value: url.searchParams.get('latestOnly') === 'true' ? latestCommit : commit
        })
      }
      return Response.json(
        url.pathname.endsWith('/pullRequests/1')
          ? { pullRequestId: 1, title: 'A change', lastMergeSourceCommit: { commitId: 'head' } }
          : { id: 'repo' }
      )
    },
    proxySession: () => null
  })
}

it('keeps a passing prefix unresolved when Azure has more pull request statuses', async () => {
  serveStatuses({
    pullRequest: [status(1, 'succeeded', 'ci', 'build')],
    continuationToken: 'next-page'
  })

  const pr = await getAzureDevOpsPullRequest('/repo', 1)
  expect(pr?.status).toBe('neutral')
  expect(pr?.checksSummary).toBeUndefined()
})

it('uses the latest commit status per context after a failed check succeeds on retry', async () => {
  const latest = { state: 'succeeded', context: { name: 'tests', genre: 'ci' } }
  serveStatuses({
    commit: [{ state: 'failed', context: latest.context }, latest],
    latestCommit: [latest]
  })

  expect(await getAzureDevOpsPullRequest('/repo', 1)).toMatchObject({
    status: 'success',
    checksSummary: { total: 1, passed: 1, failed: 0 }
  })
})

it.each(['oldest first', 'newest first'])(
  'uses the latest pull request status per context (%s)',
  async (order) => {
    const posted = [
      status(1, 'failed', 'ci', 'tests'),
      status(2, 'succeeded', 'ci', 'lint'),
      status(3, 'succeeded', 'ci', 'tests')
    ]
    serveStatuses({ pullRequest: order === 'oldest first' ? posted : posted.toReversed() })

    expect(await getAzureDevOpsPullRequest('/repo', 1)).toMatchObject({
      status: 'success',
      checksSummary: { total: 2, passed: 2, failed: 0 }
    })
  }
)

it('shows a check that passed and then failed as failed, apart from another genre', async () => {
  serveStatuses({
    pullRequest: [
      status(1, 'succeeded', 'ci', 'tests'),
      status(2, 'failed', 'ci', 'tests'),
      status(3, 'succeeded', 'nightly', 'tests')
    ]
  })

  expect(await getAzureDevOpsPullRequest('/repo', 1)).toMatchObject({
    status: 'failure',
    checksSummary: { total: 2, passed: 1, failed: 1 }
  })
})

it('keeps a passing pull request green when another status does not apply', async () => {
  serveStatuses({
    pullRequest: [
      status(1, 'succeeded', 'ci', 'build'),
      status(2, 'notApplicable', 'policy', 'docs')
    ]
  })

  expect(await getAzureDevOpsPullRequest('/repo', 1)).toMatchObject({
    status: 'success',
    checksSummary: { state: 'success', total: 2, passed: 1, neutral: 1 }
  })
})
