import { afterEach, describe, expect, it, vi } from 'vitest'
import { GiteaPullRequestFileContents } from '../../shared/rpc-contract/source-control/gitea-params'

const { repoGet, repoWrite, repoGetText } = vi.hoisted(() => ({
  repoGet: vi.fn(),
  repoWrite: vi.fn(),
  repoGetText: vi.fn()
}))

vi.mock('./requests/gitea-repo-target', () => ({
  resolveGiteaRepoTarget: async () => ({
    host: 'git.example.com',
    owner: 'team',
    repo: 'app',
    apiBaseUrl: 'https://git.example.com/api/v1',
    webBaseUrl: 'https://git.example.com',
    explicitHttpRemote: true
  })
}))

vi.mock('./requests/gitea-request', () => ({
  encodedRepoPath: (repo: { owner: string; repo: string }) => `${repo.owner}/${repo.repo}`,
  giteaRepoGet: repoGet,
  giteaRepoWrite: repoWrite,
  giteaRepoGetText: repoGetText
}))

import {
  addGiteaPullRequestReviewComment,
  getGiteaPullRequestFileContents,
  listGiteaPullRequestReviewComments
} from './pull-request-review-operations'

const target = { repoPath: '/repo' }

afterEach(() => {
  vi.clearAllMocks()
})

function reviewPages(pages: unknown[][]): void {
  repoGet.mockImplementation(async (_repo, _path, options?: { searchParams?: { page?: number } }) =>
    options?.searchParams?.page ? (pages[options.searchParams.page - 1] ?? []) : []
  )
}

describe('Gitea review comments', () => {
  it('reads every review page and stops when a server repeats its first page', async () => {
    const first = Array.from({ length: 50 }, (_, index) => ({ id: index + 1 }))
    repoGet.mockImplementationOnce(async () => first)
    repoGet.mockImplementationOnce(async () => [{ id: 51 }])
    repoGet.mockImplementationOnce(async () => first)
    await expect(listGiteaPullRequestReviewComments(target, 7)).resolves.toEqual([])
    expect(repoGet).toHaveBeenCalledTimes(3)
  })

  it('refuses to post while the user has a pending review that Gitea would submit', async () => {
    reviewPages([[{ id: 3, state: 'PENDING' }]])
    const result = await addGiteaPullRequestReviewComment(target, 7, {
      path: 'src/a.ts',
      line: 4,
      body: 'Looks off',
      commitId: 'abc123'
    })
    expect(result.ok).toBe(false)
    expect(repoWrite).not.toHaveBeenCalled()
  })

  it('anchors a new review comment to the displayed head commit', async () => {
    reviewPages([[{ id: 3, state: 'COMMENT' }]])
    repoWrite.mockResolvedValue({ ok: true, data: null })
    await expect(
      addGiteaPullRequestReviewComment(target, 7, {
        path: 'src/a.ts',
        line: 4,
        body: 'Looks off',
        commitId: 'abc123'
      })
    ).resolves.toEqual({ ok: true })
    expect(repoWrite).toHaveBeenCalledWith(
      expect.anything(),
      '/repos/team/app/pulls/7/reviews',
      expect.objectContaining({
        body: expect.objectContaining({
          commit_id: 'abc123',
          comments: [{ path: 'src/a.ts', body: 'Looks off', new_position: 4 }]
        })
      })
    )
  })
})

describe('Gitea PR file paths', () => {
  it.each(['../other/capture', 'a/./b', '..'])('rejects %s', (path) => {
    const parsed = GiteaPullRequestFileContents.safeParse({
      repo: '/repo',
      path,
      status: 'added',
      baseSha: 'a',
      headSha: 'b'
    })
    expect(parsed.success).toBe(false)
  })

  it('keeps nested paths and dotfiles valid', () => {
    const parsed = GiteaPullRequestFileContents.safeParse({
      repo: '/repo',
      path: 'src/.config/a..b.ts',
      oldPath: '.github/x.yml',
      status: 'renamed',
      baseSha: 'a',
      headSha: 'b'
    })
    expect(parsed.success).toBe(true)
  })

  it('never builds an authenticated raw URL that leaves the repository', async () => {
    await expect(
      getGiteaPullRequestFileContents(target, {
        path: '../../../forge-b/capture',
        status: 'added',
        baseSha: 'a',
        headSha: 'b'
      })
    ).rejects.toThrow('Invalid file path')
    expect(repoGetText).not.toHaveBeenCalled()
  })

  it('reads a file whose name is a literal percent-encoded dot', async () => {
    repoGetText.mockResolvedValue('content')
    const parsed = GiteaPullRequestFileContents.safeParse({
      repo: '/repo',
      path: 'a/%2e%2e/b',
      status: 'added',
      baseSha: 'a',
      headSha: 'b'
    })
    expect(parsed.success).toBe(true)
    await getGiteaPullRequestFileContents(target, {
      path: 'a/%2e%2e/b',
      status: 'added',
      baseSha: 'a',
      headSha: 'b'
    })
    expect(repoGetText).toHaveBeenCalledWith(
      expect.anything(),
      '/repos/team/app/raw/a/%252e%252e/b',
      { searchParams: { ref: 'b' } }
    )
  })
})
