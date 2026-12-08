import { beforeEach, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { readPullRequestSidebarQuery } from '../lookup/pull-request-sidebar-query'
import { readGraphQLPRCheckPages } from './pr-check-rollup'

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ghExecFileAsync: vi.fn()
}))
vi.mock('../../api/rate-limit', () => ({
  noteRepositoryRateLimitSpend: vi.fn(),
  repositoryRateLimitGuard: () => ({ blocked: false }),
  spendsSharedGitHubComQuota: () => false
}))

const headSha = 'b'.repeat(40)

function checkRun(databaseId: number, conclusion: string, withWorkflowRun: boolean) {
  return {
    __typename: 'CheckRun',
    name: 'PR checks',
    databaseId,
    status: 'COMPLETED',
    conclusion,
    checkSuite: {
      databaseId: databaseId + 1000,
      ...(withWorkflowRun
        ? {
            workflowRun: {
              databaseId: databaseId + 2000,
              event: 'pull_request',
              workflow: { databaseId: 5 }
            }
          }
        : {})
    }
  }
}

function page(withWorkflowRun: boolean) {
  return {
    stdout: JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            number: 42,
            headRefOid: headSha,
            commits: {
              nodes: [
                {
                  commit: {
                    oid: headSha,
                    statusCheckRollup: {
                      contexts: {
                        nodes: [
                          checkRun(101, 'SUCCESS', withWorkflowRun),
                          checkRun(100, 'CANCELLED', withWorkflowRun)
                        ],
                        pageInfo: { hasNextPage: false, endCursor: null }
                      }
                    },
                    checkSuites: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }
                  }
                }
              ]
            }
          }
        }
      }
    }),
    stderr: ''
  }
}

function graphQLFailure(errors: unknown[]) {
  return Object.assign(new Error('gh: GraphQL error'), {
    stdout: JSON.stringify({ errors }),
    stderr: ''
  })
}

function selectsWorkflowRun(call: number): boolean {
  const args = vi.mocked(ghExecFileAsync).mock.calls[call]?.[0] ?? []
  return args.some((arg) => arg.startsWith('query=') && arg.includes('workflowRun'))
}

const repository = { owner: 'acme', repo: 'widgets', host: 'ghes.example.com' }

beforeEach(() => {
  vi.mocked(ghExecFileAsync).mockReset()
})

it('retries once without workflowRun on a schema error and skips it on later reads', async () => {
  const options = { env: { GH_CONFIG_DIR: '/schema-error' } }
  vi.mocked(ghExecFileAsync)
    .mockRejectedValueOnce(
      graphQLFailure([{ message: "Field 'event' doesn't exist on type 'WorkflowRun'" }])
    )
    .mockResolvedValueOnce(page(false))
    .mockResolvedValueOnce(page(false))

  const first = await readGraphQLPRCheckPages(repository, 42, options)
  expect(first.contexts.map((context) => context.__typename === 'CheckRun' && context.databaseId))
    // Without workflow identity nothing is dropped.
    .toEqual([101, 100])
  await readGraphQLPRCheckPages(repository, 42, options)

  expect(vi.mocked(ghExecFileAsync)).toHaveBeenCalledTimes(3)
  expect([0, 1, 2].map(selectsWorkflowRun)).toEqual([true, false, false])
})

it('retries without workflowRun when the credential is denied it', async () => {
  const options = { env: { GH_CONFIG_DIR: '/forbidden' } }
  vi.mocked(ghExecFileAsync)
    .mockRejectedValueOnce(
      graphQLFailure([
        {
          type: 'FORBIDDEN',
          message: 'Resource not accessible by integration',
          path: ['repository', 'pullRequest', 'commits', 'checkSuite', 'workflowRun']
        }
      ])
    )
    .mockResolvedValueOnce(page(false))

  await readGraphQLPRCheckPages(repository, 42, options)

  expect([0, 1].map(selectsWorkflowRun)).toEqual([true, false])
})

it('keeps workflowRun for other hosts and credentials and drops superseded runs there', async () => {
  vi.mocked(ghExecFileAsync)
    .mockRejectedValueOnce(
      graphQLFailure([{ message: "Field 'workflow' doesn't exist on type 'WorkflowRun'" }])
    )
    .mockResolvedValueOnce(page(false))
    .mockResolvedValueOnce(page(true))
    .mockResolvedValueOnce(page(true))

  await readGraphQLPRCheckPages(repository, 42, { env: { GH_CONFIG_DIR: '/old-ghes' } })
  const otherCredential = await readGraphQLPRCheckPages(repository, 42, {
    env: { GH_CONFIG_DIR: '/other' }
  })
  await readGraphQLPRCheckPages({ ...repository, host: 'github.com' }, 42, {
    env: { GH_CONFIG_DIR: '/old-ghes' }
  })

  expect([0, 1, 2, 3].map(selectsWorkflowRun)).toEqual([true, false, true, true])
  expect(
    otherCredential.contexts.map(
      (context) => context.__typename === 'CheckRun' && context.databaseId
    )
  ).toEqual([101])
})

it('does not retry on unrelated GraphQL errors', async () => {
  const failure = graphQLFailure([
    { type: 'RATE_LIMITED', message: 'API rate limit exceeded' },
    { message: "Field 'event' doesn't exist on type 'WorkflowRun'" }
  ])
  vi.mocked(ghExecFileAsync).mockRejectedValueOnce(failure).mockResolvedValueOnce(page(true))

  await expect(
    readGraphQLPRCheckPages(repository, 42, { env: { GH_CONFIG_DIR: '/rate-limited' } })
  ).rejects.toBe(failure)
  await readGraphQLPRCheckPages(repository, 42, { env: { GH_CONFIG_DIR: '/rate-limited' } })

  expect([0, 1].map(selectsWorkflowRun)).toEqual([true, true])
})

it('keeps sidebar checks available when the credential is denied workflowRun', async () => {
  const sidebarPage = (withWorkflowRun: boolean, errors?: unknown[]) => {
    const pullRequest = JSON.parse(page(withWorkflowRun).stdout).data.repository.pullRequest
    return JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            ...pullRequest,
            title: 'Fix',
            state: 'OPEN',
            url: 'https://github.com/acme/widgets/pull/42',
            updatedAt: '2026-01-01T00:00:00Z',
            isDraft: false,
            mergeable: 'MERGEABLE',
            reviewDecision: null,
            mergeStateStatus: 'CLEAN',
            autoMergeRequest: null,
            baseRefName: 'main',
            headRefName: 'fix',
            baseRefOid: 'c'.repeat(40),
            isCrossRepository: false,
            headRepositoryOwner: { login: 'acme' },
            headRepository: { name: 'widgets' },
            stack: null,
            stackEntry: null
          }
        }
      },
      ...(errors ? { errors } : {})
    })
  }
  const denied = [
    {
      type: 'FORBIDDEN',
      message: 'Resource not accessible by integration',
      path: ['repository', 'pullRequest', 'commits', 'nodes', 0, 'checkSuite', 'workflowRun']
    }
  ]
  vi.mocked(ghExecFileAsync)
    .mockRejectedValueOnce(
      Object.assign(new Error('gh: Resource not accessible'), {
        stdout: sidebarPage(false, denied),
        stderr: ''
      })
    )
    .mockResolvedValueOnce({ stdout: sidebarPage(false), stderr: '' })

  const result = await readPullRequestSidebarQuery(
    { owner: 'acme', repo: 'widgets', host: 'github.com' },
    42,
    { env: { GH_CONFIG_DIR: '/sidebar-forbidden' } }
  )

  expect(result?.checksUnavailable).toBe(false)
  expect(result?.statusCheckRollup).toHaveLength(2)
  expect([0, 1].map(selectsWorkflowRun)).toEqual([true, false])
})
