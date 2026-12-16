import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { fetchWorkItemPreview } from './work-item-preview'

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ghExecFileAsync: vi.fn()
}))
vi.mock('../../api/rate-limit', () => ({
  noteRepositoryRateLimitSpend: vi.fn(),
  repositoryRateLimitGuard: () => ({ blocked: false })
}))

const repo = { owner: 'acme', repo: 'demo', host: 'github.com' }

type RollupContextNode =
  | { __typename: 'CheckRun'; status: string; conclusion: string | null }
  | { __typename: 'StatusContext'; state: string }
  | null

function rollup(
  state: string,
  nodes: RollupContextNode[],
  { totalCount = nodes.length, hasNextPage = false } = {}
) {
  return {
    state,
    contexts: {
      totalCount,
      pageInfo: { hasNextPage },
      nodes
    }
  }
}

function prNode(
  statusCheckRollup: ReturnType<typeof rollup> | null,
  overrides: Record<string, unknown> = {}
) {
  return {
    __typename: 'PullRequest',
    number: 412,
    title: 'Show CI status on inline PR preview card',
    url: 'https://github.com/acme/demo/pull/412',
    updatedAt: '2026-12-12T10:00:00Z',
    author: { __typename: 'User', login: 'octocat', avatarUrl: 'https://example.com/a.png' },
    labels: { nodes: [], pageInfo: { hasNextPage: false } },
    assignees: { nodes: [], pageInfo: { hasNextPage: false } },
    pullState: 'OPEN',
    isDraft: false,
    headRefName: 'feat/ci',
    baseRefName: 'main',
    headRefOid: 'a'.repeat(40),
    headRepositoryOwner: { login: 'acme' },
    additions: 42,
    deletions: 7,
    changedFiles: 3,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    autoMergeRequest: null,
    statusCheckRollup,
    reviewRequests: { nodes: [], pageInfo: { hasNextPage: false } },
    ...overrides
  }
}

function graphqlResult(issueOrPullRequest: Record<string, unknown>) {
  return {
    stdout: JSON.stringify({ data: { repository: { issueOrPullRequest } } }),
    stderr: ''
  }
}

beforeEach(() => {
  vi.mocked(ghExecFileAsync).mockReset()
})

describe('fetchWorkItemPreview', () => {
  it('derives checksSummary and checksStatus from complete GraphQL statusCheckRollup contexts', async () => {
    vi.mocked(ghExecFileAsync)
      .mockResolvedValueOnce(
        graphqlResult(
          prNode(
            rollup('SUCCESS', [
              { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' },
              { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SKIPPED' },
              { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'NEUTRAL' },
              { __typename: 'StatusContext', state: 'SUCCESS' }
            ])
          )
        )
      )
      .mockResolvedValueOnce(
        graphqlResult(
          prNode(
            rollup('ERROR', [
              { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' },
              { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'FAILURE' },
              { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'CANCELLED' }
            ])
          )
        )
      )
      .mockResolvedValueOnce(
        graphqlResult(
          prNode(
            rollup('EXPECTED', [
              { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' },
              { __typename: 'CheckRun', status: 'IN_PROGRESS', conclusion: null },
              { __typename: 'StatusContext', state: 'PENDING' }
            ])
          )
        )
      )
      .mockResolvedValueOnce(graphqlResult(prNode(null)))

    const passing = await fetchWorkItemPreview('/repo', repo, 412, 'pr')
    const failing = await fetchWorkItemPreview('/repo', repo, 412, 'pr')
    const pending = await fetchWorkItemPreview('/repo', repo, 412, 'pr')
    const none = await fetchWorkItemPreview('/repo', repo, 412, 'pr')

    expect(passing?.checksStatus).toBe('success')
    expect(passing?.checksSummary).toEqual({
      state: 'success',
      total: 4,
      passed: 3,
      failed: 0,
      cancelled: 0,
      pending: 0,
      neutral: 1
    })
    expect(failing?.checksStatus).toBe('failure')
    expect(failing?.checksSummary).toEqual({
      state: 'failure',
      total: 3,
      passed: 1,
      failed: 2,
      cancelled: 1,
      pending: 0,
      neutral: 0
    })
    expect(pending?.checksStatus).toBe('pending')
    expect(pending?.checksSummary).toEqual({
      state: 'pending',
      total: 3,
      passed: 1,
      failed: 0,
      cancelled: 0,
      pending: 2,
      neutral: 0
    })
    expect(none?.checksStatus).toBeUndefined()
    expect(none?.checksSummary).toBeUndefined()
  })

  it('omits checksSummary while preserving checksStatus when contexts are truncated', async () => {
    vi.mocked(ghExecFileAsync)
      .mockResolvedValueOnce(
        graphqlResult(
          prNode(
            rollup(
              'FAILURE',
              [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' }],
              { totalCount: 120, hasNextPage: true }
            )
          )
        )
      )
      .mockResolvedValueOnce(
        graphqlResult(
          prNode(
            rollup('PENDING', [null], {
              totalCount: 1,
              hasNextPage: false
            })
          )
        )
      )

    const paginated = await fetchWorkItemPreview('/repo', repo, 412, 'pr')
    const partialNull = await fetchWorkItemPreview('/repo', repo, 412, 'pr')

    expect(paginated?.checksStatus).toBe('failure')
    expect(paginated?.checksSummary).toBeUndefined()
    expect(partialNull?.checksStatus).toBe('pending')
    expect(partialNull?.checksSummary).toBeUndefined()
  })

  it('resolves bare number links to PRs with CI counts via the single GraphQL preview query', async () => {
    vi.mocked(ghExecFileAsync).mockResolvedValueOnce(
      graphqlResult(
        prNode(
          rollup('FAILURE', [
            { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' },
            { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'FAILURE' }
          ])
        )
      )
    )

    const item = await fetchWorkItemPreview('/repo', { owner: 'acme', repo: 'demo' }, 412, 'issue')

    expect(item?.type).toBe('pr')
    expect(item?.checksStatus).toBe('failure')
    expect(item?.checksSummary?.failed).toBe(1)
    expect(item?.checksSummary?.total).toBe(2)
  })

  it('returns null when an explicit PR link points to an issue number', async () => {
    vi.mocked(ghExecFileAsync).mockResolvedValueOnce(
      graphqlResult({
        __typename: 'Issue',
        number: 412,
        title: 'An issue',
        url: 'https://github.com/acme/demo/issues/412',
        updatedAt: '2026-12-12T10:00:00Z',
        author: null,
        labels: { nodes: [], pageInfo: { hasNextPage: false } },
        assignees: { nodes: [], pageInfo: { hasNextPage: false } },
        issueState: 'OPEN',
        comments: { totalCount: 0 }
      })
    )

    await expect(fetchWorkItemPreview('/repo', repo, 412, 'pr')).resolves.toBeNull()
  })

  it('preserves the issue close reason in a GraphQL preview', async () => {
    vi.mocked(ghExecFileAsync).mockResolvedValueOnce(
      graphqlResult({
        __typename: 'Issue',
        number: 701,
        title: 'Closed issue',
        url: 'https://github.com/acme/demo/issues/701',
        updatedAt: '2026-12-12T10:00:00Z',
        author: null,
        labels: { nodes: [], pageInfo: { hasNextPage: false } },
        assignees: { nodes: [], pageInfo: { hasNextPage: false } },
        issueState: 'CLOSED',
        stateReason: 'NOT_PLANNED',
        comments: { totalCount: 2 }
      })
    )

    const item = await fetchWorkItemPreview('/repo', repo, 701, 'issue')

    expect(item).toMatchObject({ state: 'closed', stateReason: 'not_planned' })
  })

  it('falls back to REST on GitHub Enterprise hosts without checksStatus', async () => {
    vi.mocked(ghExecFileAsync).mockResolvedValueOnce({
      stdout: JSON.stringify({
        number: 412,
        title: 'GHES PR',
        state: 'open',
        html_url: 'https://ghe.example.com/acme/demo/pull/412',
        updated_at: '2026-12-12T10:00:00Z',
        user: { login: 'octocat', avatar_url: '' },
        labels: []
      }),
      stderr: ''
    })

    const item = await fetchWorkItemPreview(
      '/repo',
      { owner: 'acme', repo: 'demo', host: 'ghe.example.com' },
      412,
      'pr'
    )

    expect(item?.title).toBe('GHES PR')
    expect(item?.checksStatus).toBeUndefined()
    expect(item?.checksSummary).toBeUndefined()
  })

  it('preserves GraphQL issue label colors in preview items', async () => {
    vi.mocked(ghExecFileAsync).mockResolvedValueOnce(
      graphqlResult({
        __typename: 'Issue',
        number: 36062,
        title: 'Show GitHub label colors',
        url: 'https://github.com/acme/demo/issues/36062',
        updatedAt: '2026-12-15T10:00:00Z',
        author: { __typename: 'User', login: 'octocat', avatarUrl: 'https://example.com/a.png' },
        labels: {
          nodes: [
            { name: 'bug', color: 'd73a4a' },
            { name: 'enhancement', color: 'a2eeef' }
          ],
          pageInfo: { hasNextPage: false }
        },
        assignees: { nodes: [], pageInfo: { hasNextPage: false } },
        issueState: 'OPEN',
        comments: { totalCount: 1 }
      })
    )

    const item = await fetchWorkItemPreview('/repo', repo, 36062, 'issue')

    expect(item?.labels).toEqual(['bug', 'enhancement'])
    expect(item?.labelColors).toEqual({ bug: 'd73a4a', enhancement: 'a2eeef' })
  })
})
