import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import {
  getAzureDevOpsPullRequestForBranch,
  getAzureDevOpsPullRequestForBranchOrThrow
} from './client'

const { getReviewBranchSource } = vi.hoisted(() => ({ getReviewBranchSource: vi.fn() }))

vi.mock('../github/client/lookup/tracked-upstream-branch', () => ({ getReviewBranchSource }))
vi.mock('../git/remotes/remote-url-probe', () => ({
  readRemoteUrl: async () => 'https://dev.azure.com/acme/platform/_git/web-app'
}))

const pull = (pullRequestId: number, status: string, forkId?: string) => ({
  pullRequestId,
  title: 'Review',
  status,
  creationDate: new Date(pullRequestId * 1000).toISOString(),
  ...(forkId ? { forkSource: { repository: { id: forkId } } } : {})
})

function servePulls(...pulls: ReturnType<typeof pull>[]): void {
  setMainHttpClient({
    fetch: async (input: string | URL) => {
      const url = new URL(input)
      const [, repository, rest = ''] = /\/repositories\/([^/]+)(\/.*)?$/.exec(url.pathname) ?? []
      if (!rest) {
        return Response.json({ id: `${repository}-id` })
      }
      if (rest === '/pullRequests') {
        const activeOnly = url.searchParams.get('searchCriteria.status') === 'active'
        return Response.json({
          value: pulls.filter((pr) => !activeOnly || pr.status === 'active')
        })
      }
      const exact = pulls.find((pr) => rest === `/pullRequests/${pr.pullRequestId}`)
      return Response.json(exact ?? { value: [] }, {
        status: exact || rest.endsWith('/statuses') ? 200 : 404
      })
    },
    proxySession: () => null
  })
}

const lookup = (linked?: number) =>
  getAzureDevOpsPullRequestForBranchOrThrow('/repo', 'fix', linked)

beforeEach(() => {
  vi.stubEnv('ORCA_AZURE_DEVOPS_API_BASE_URL', '')
  getReviewBranchSource.mockReset().mockRejectedValue(new Error('no push source'))
})

afterEach(() => {
  setMainHttpClient(null)
  vi.unstubAllEnvs()
})

it.each(['active', 'abandoned'])(
  "never takes a fork's %s PR for the branch while its push source is unknown",
  async (status) => {
    servePulls(pull(9, status, 'stranger-id'))
    await expect(lookup()).rejects.toThrow('Cannot establish the branch review source')
    await expect(getAzureDevOpsPullRequestForBranch('/repo', 'fix')).resolves.toBeNull()
    await expect(lookup(9)).resolves.toMatchObject({ number: 9 })

    servePulls(pull(9, status, 'stranger-id'), pull(3, 'active'))
    await expect(lookup()).resolves.toMatchObject({ number: 3 })

    servePulls()
    await expect(lookup()).resolves.toBeNull()

    servePulls(pull(9, status, 'my-fork-id'))
    getReviewBranchSource.mockResolvedValue({
      urls: ['https://dev.azure.com/acme/platform/_git/my-fork']
    })
    await expect(lookup()).resolves.toMatchObject({ number: 9 })
  }
)

it.each([
  ['https://acme.visualstudio.com/platform/_git/my-fork', true],
  ['https://dev.azure.com/other/platform/_git/my-fork', false],
  ['http://acme.visualstudio.com/platform/_git/my-fork', false],
  ['https://acme.visualstudio.com:8443/platform/_git/my-fork', false]
])("asks %s for the push repository only inside the origin's organization", async (url, asked) => {
  servePulls(pull(9, 'active', 'my-fork-id'))
  getReviewBranchSource.mockResolvedValue({ urls: [url] })
  await (asked
    ? expect(lookup()).resolves.toMatchObject({ number: 9 })
    : expect(lookup()).rejects.toThrow('Cannot establish the branch review source'))
})
