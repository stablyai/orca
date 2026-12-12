import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getPRChecksObservationMock, getPRCommentsMock, getPRDetailContextMock, getPRFilesMock } =
  vi.hoisted(() => ({
    getPRChecksObservationMock: vi.fn(),
    getPRCommentsMock: vi.fn(),
    getPRDetailContextMock: vi.fn(),
    getPRFilesMock: vi.fn()
  }))

vi.mock('../repositories/github-repository-identity', () => ({
  withGitHubRepoExecution: (_path: string, _conn: unknown, _opts: unknown, fn: () => unknown) =>
    fn()
}))
vi.mock('../execution/github-operation-slots', () => ({
  acquire: vi.fn().mockResolvedValue(undefined),
  release: vi.fn()
}))
vi.mock('../repositories/github-api-repository', () => ({
  resolveGitHubRepoExecution: vi.fn().mockResolvedValue({
    ownerRepo: { owner: 'sample-org', repo: 'sample-repo' }
  })
}))
vi.mock('../client/fetch/get-work-item', () => ({
  getWorkItemWithRepository: vi.fn().mockResolvedValue({
    item: {
      id: 'https://github.com/sample-org/sample-repo/pull/42',
      type: 'pr',
      number: 42,
      title: 'Sample PR',
      state: 'open',
      url: 'https://github.com/sample-org/sample-repo/pull/42',
      labels: [],
      updatedAt: '2026-01-05T09:00:00Z',
      author: 'alice',
      headSha: 'abc123'
    },
    repository: { owner: 'sample-org', repo: 'sample-repo' }
  }),
  getWorkItemWithExactRepository: vi.fn()
}))
vi.mock('../pull-requests/files/pull-request-detail-context', () => ({
  getPRDetailContext: getPRDetailContextMock
}))
vi.mock('../pull-requests/files/pull-request-file-data', () => ({
  getPRFiles: getPRFilesMock,
  getPRMetadata: vi.fn(),
  mergePRFileViewedStates: (files: unknown[]) => files
}))
vi.mock('../client/fetch/get-pr-comments', () => ({
  getPRComments: getPRCommentsMock
}))
vi.mock('../client/check/get-pr-checks', () => ({
  getPRChecksObservation: getPRChecksObservationMock
}))
vi.mock('./work-item-participants', () => ({
  enrichItemDisplayAvatars: (item: unknown) => item,
  getMentionParticipants: vi.fn().mockResolvedValue([]),
  getWorkItemParticipants: vi.fn().mockResolvedValue([])
}))

import { getWorkItemDetails } from './work-item-details'

describe('getWorkItemDetails skipChecksAndComments', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getPRDetailContextMock.mockResolvedValue({
      viewedStates: { pullRequestId: 'PR_42', viewedByPath: new Map() },
      participants: [],
      metadata: { body: 'PR description', headSha: 'abc123', baseSha: 'def456' }
    })
    getPRFilesMock.mockResolvedValue([])
    getPRCommentsMock.mockResolvedValue([
      { id: 1, author: 'bob', body: 'hi', createdAt: '', url: '' }
    ])
    getPRChecksObservationMock.mockResolvedValue({
      checks: [{ name: 'ci', status: 'completed', conclusion: 'success', url: '' }]
    })
  })

  it('skips PR checks and comments reads when skipChecksAndComments is true', async () => {
    const result = await getWorkItemDetails(
      '/repo',
      42,
      'pr',
      null,
      {},
      undefined,
      undefined,
      false,
      undefined,
      { skipChecksAndComments: true }
    )
    expect(result?.body).toBe('PR description')
    expect(result?.comments).toEqual([])
    expect(result?.checks).toEqual([])
    expect(getPRCommentsMock).not.toHaveBeenCalled()
    expect(getPRChecksObservationMock).not.toHaveBeenCalled()
  })

  it('fetches PR checks and comments when skipChecksAndComments is omitted', async () => {
    const result = await getWorkItemDetails('/repo', 42, 'pr')
    expect(result?.comments).toHaveLength(1)
    expect(result?.checks).toHaveLength(1)
    expect(getPRCommentsMock).toHaveBeenCalledTimes(1)
    expect(getPRChecksObservationMock).toHaveBeenCalledTimes(1)
  })
})
