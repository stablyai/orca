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

function prNode(
  statusCheckRollup: { state: string } | null,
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
  it('maps GraphQL statusCheckRollup state for explicit PR links without inventing checksSummary', async () => {
    vi.mocked(ghExecFileAsync)
      .mockResolvedValueOnce(graphqlResult(prNode({ state: 'SUCCESS' })))
      .mockResolvedValueOnce(graphqlResult(prNode({ state: 'ERROR' })))
      .mockResolvedValueOnce(graphqlResult(prNode({ state: 'EXPECTED' })))
      .mockResolvedValueOnce(graphqlResult(prNode(null)))

    const passing = await fetchWorkItemPreview('/repo', repo, 412, 'pr')
    const failing = await fetchWorkItemPreview('/repo', repo, 412, 'pr')
    const pending = await fetchWorkItemPreview('/repo', repo, 412, 'pr')
    const none = await fetchWorkItemPreview('/repo', repo, 412, 'pr')

    expect(passing?.checksStatus).toBe('success')
    expect(passing?.checksSummary).toBeUndefined()
    expect(failing?.checksStatus).toBe('failure')
    expect(pending?.checksStatus).toBe('pending')
    expect(none?.checksStatus).toBeUndefined()
    expect(none?.checksSummary).toBeUndefined()
  })

  it('resolves bare number links to PRs with CI status via the single GraphQL preview query', async () => {
    vi.mocked(ghExecFileAsync).mockResolvedValueOnce(graphqlResult(prNode({ state: 'FAILURE' })))

    const item = await fetchWorkItemPreview('/repo', { owner: 'acme', repo: 'demo' }, 412, 'issue')

    expect(item?.type).toBe('pr')
    expect(item?.checksStatus).toBe('failure')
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
  })
})
