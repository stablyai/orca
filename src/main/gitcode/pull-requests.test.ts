import { expect, it, vi } from 'vitest'
import { HostedReviewApiRequestError } from '../source-control/hosted-review-api-request'
import { gitCodeSlug } from './provider'
import { gitCodeBranchReview, gitCodeReviewByUrl } from './pull-requests'

import { gitCodeRequest } from './api-request'
vi.mock('./api-request', () => ({ gitCodeRequest: vi.fn() }))

it('recognizes only GitCode repository paths on supported transports', () => {
  for (const remote of [
    'https://gitcode.com/team/repo.git',
    'https://git@www.gitcode.com/TEAM/Repo.git',
    'git@gitcode.com:team/repo.git',
    'ssh://git@gitcode.com/team/repo'
  ]) {
    expect(gitCodeSlug(remote)).toBe('team/repo')
  }
  for (const remote of [
    'https://gitcode.com.invalid/team/repo',
    'https://gitcode.com/../repo',
    'git@github.com:team/repo'
  ]) {
    expect(gitCodeSlug(remote)).toBeNull()
  }
})

it('skips identically named fork branches and only surfaces merged reviews at the checked-out head', async () => {
  const pr = {
    number: 8,
    title: 'Review',
    state: 'merged',
    updated_at: '2026-01-01T00:00:00Z',
    head: { ref: 'feature', sha: 'abc', repo: { full_path: 'team/repo' } }
  }
  vi.mocked(gitCodeRequest).mockResolvedValue([
    { ...pr, state: 'open', head: { ...pr.head, repo: { full_path: 'fork/repo' } } },
    pr
  ])
  expect(
    await gitCodeBranchReview('team/repo', { branch: 'feature', currentHeadOid: 'def' })
  ).toBeNull()
  expect(
    await gitCodeBranchReview('team/repo', { branch: 'feature', currentHeadOid: 'abc' })
  ).toMatchObject({
    number: 8,
    state: 'merged',
    url: 'https://gitcode.com/team/repo/merge_requests/8'
  })
})

it('only reuses the pipeline result for the same head as the conflict check', async () => {
  const pr = {
    number: 9,
    title: 'Feature',
    state: 'opened',
    updated_at: '2026-01-01T00:00:00Z',
    head: { ref: 'feature', sha: 'abc', repo: { full_path: 'fork/repo' } }
  }
  let detailHead = 'abc'
  vi.mocked(gitCodeRequest).mockImplementation(async (path) =>
    path.includes('?')
      ? [{ ...pr, pipeline_status: 'failed' }]
      : {
          ...pr,
          head: { ...pr.head, sha: detailHead },
          mergeable_state: { conflict_passed: false }
        }
  )
  expect(await gitCodeBranchReview('team/repo', { branch: 'feature' }, 'fork/repo')).toMatchObject({
    status: 'failure',
    mergeable: 'CONFLICTING'
  })
  detailHead = 'def'
  expect(await gitCodeBranchReview('team/repo', { branch: 'feature' }, 'fork/repo')).toMatchObject({
    status: 'neutral',
    mergeable: 'CONFLICTING'
  })
})

it('preserves duplicate detection when historical PRs fill the bounded branch lookup', async () => {
  const pr = {
    number: 19,
    state: 'open',
    title: 'Pending review',
    updated_at: '2026-01-01T00:00:00Z',
    head: { ref: 'topic/one', sha: 'abc', repo: { full_path: 'Team/Repo' } }
  }
  vi.mocked(gitCodeRequest).mockImplementation(async (path) => {
    if (!path.includes('?')) {
      return pr
    }
    const query = new URLSearchParams(path.split('?')[1])
    if (query.get('head') !== 'topic/one') {
      return []
    }
    return query.get('state') === 'open'
      ? [pr]
      : Array.from({ length: 100 }, () => ({ ...pr, state: 'closed' }))
  })
  expect(await gitCodeBranchReview('team/repo', { branch: 'topic/one' })).toMatchObject({
    number: 19,
    state: 'open'
  })
})

it('continues past a PR merged at another head between listing and detail lookup', async () => {
  const head = { ref: 'main', sha: 'old', repo: { full_path: 'fork/project' } }
  const row = { number: 5, title: 'First', state: 'open', updated_at: '2026-01-02', head }
  const next = { ...row, number: 4, title: 'Second', head: { ...head, sha: 'current' } }
  vi.mocked(gitCodeRequest).mockImplementation(async (path) => {
    if (path.includes('?')) {
      return [row, next]
    }
    if (path.endsWith('/5')) {
      return { ...row, state: 'merged' }
    }
    return next
  })
  expect(
    await gitCodeBranchReview(
      'team/project',
      { branch: 'main', currentHeadOid: 'current' },
      'fork/project'
    )
  ).toMatchObject({ number: 4, state: 'open' })
})

it('resolves a linked fork PR and inherits CI only from its own list row and head', async () => {
  const row = {
    number: 12,
    title: 'Feature',
    state: 'open',
    updated_at: '2026-01-01',
    head: { ref: 'main', sha: 'current', repo: { full_path: 'fork/issues' } }
  }
  let sha = 'current'
  vi.mocked(gitCodeRequest).mockImplementation(async (path) => {
    if (path === 'repos/team/issues/pulls/12') {
      return row
    }
    return [
      { ...row, number: 11, pipeline_status: 'passed' },
      { ...row, head: { ...row.head, sha }, pipeline_status: 'failed' }
    ]
  })
  const url = 'http://gitcode.com/Team/Issues/pull/12/files'
  expect(await gitCodeReviewByUrl(url, {})).toMatchObject({
    url: 'https://gitcode.com/team/issues/merge_requests/12',
    status: 'failure'
  })
  sha = 'older'
  expect(await gitCodeReviewByUrl(url, {})).toMatchObject({ status: 'neutral' })
})

it('discovers an origin-only fork PR in its parent and keeps same-repo matches', async () => {
  const remotes = await import('../git/remotes/remote-url-probe')
  const probe = vi.spyOn(remotes, 'readRemoteUrl').mockImplementation(async (_, name) => {
    if (name === 'origin') {
      return 'git@gitcode.com:chenyang159/KPTorch.git'
    }
    throw new Error('No such remote')
  })
  const input = {
    executionHostId: 'local' as const,
    repoPath: '/fork',
    branch: 'perf/nhwc-1x1-conv-gemm'
  }
  const row = {
    number: 16,
    state: 'open',
    title: 'Convolution',
    updated_at: '2026-12-15',
    head: { ref: input.branch, sha: 'abc', repo: { full_path: 'chenyang159/KPTorch' } }
  }
  const other = { ...row, number: 3, head: { ...row.head, repo: { full_path: 'other/KPTorch' } } }
  let failurePath: string | undefined
  let upstream = [other, row]
  let local: (typeof row)[] = []
  vi.mocked(gitCodeRequest).mockImplementation(async (path) => {
    if (
      failurePath &&
      (path === failurePath || (failurePath.endsWith('?') && path.startsWith(failurePath)))
    ) {
      throw new HostedReviewApiRequestError('Access denied', { status: 403 })
    }
    if (path === 'repos/chenyang159/kptorch') {
      return { parent: { full_name: 'KunpengAI/KPTorch' } }
    }
    const rows = path.startsWith('repos/kunpengai/kptorch/') ? upstream : local
    return path.includes('?') ? rows : rows.find((pr) => path.endsWith(`/${pr.number}`))
  })
  try {
    const { gitCodeForgeProvider } = await import('./provider')
    expect(await gitCodeForgeProvider.getReviewForBranch(input)).toMatchObject({
      url: 'https://gitcode.com/kunpengai/kptorch/merge_requests/16'
    })
    upstream = [other]
    expect(await gitCodeForgeProvider.getReviewForBranch(input)).toBeNull()
    local = [row]
    expect(await gitCodeForgeProvider.getReviewForBranch(input)).toMatchObject({
      url: 'https://gitcode.com/chenyang159/kptorch/merge_requests/16'
    })
    for (failurePath of ['repos/kunpengai/kptorch/pulls?', 'repos/chenyang159/kptorch']) {
      local = [{ ...row, state: 'closed' }]
      await expect(gitCodeForgeProvider.getReviewForBranch(input)).resolves.toMatchObject({
        state: 'closed',
        url: 'https://gitcode.com/chenyang159/kptorch/merge_requests/16',
        gitCodeParentLookupFailure: 'forbidden'
      })
      local = []
      await expect(gitCodeForgeProvider.getReviewForBranch(input)).rejects.toThrow('Access denied')
    }
  } finally {
    probe.mockRestore()
  }
})

it('binds linkedReviewUrl lookups to the workspace repository relationship', async () => {
  const remotes = await import('../git/remotes/remote-url-probe')
  let upstreamRemote: string | null = null
  const probe = vi.spyOn(remotes, 'readRemoteUrl').mockImplementation(async (_, name) => {
    if (name === 'origin') {
      return 'git@gitcode.com:fork-user/scoped-repo.git'
    }
    if (name === 'upstream' && upstreamRemote) {
      return upstreamRemote
    }
    throw new Error('No such remote')
  })
  const makePr = (number: number, repo: string) => ({
    number,
    state: 'open',
    title: `PR #${number}`,
    updated_at: '2026-12-15',
    pipeline_status: 'passed',
    head: { ref: 'feature', sha: 'abc', repo: { full_path: repo } }
  })
  const requestedPaths: string[] = []
  vi.mocked(gitCodeRequest).mockImplementation(async (path) => {
    requestedPaths.push(path)
    if (path === 'repos/fork-user/scoped-repo') {
      return { parent: { full_name: 'parent-org/scoped-repo' } }
    }
    if (path === 'repos/fork-user/scoped-repo/pulls/1') {
      return makePr(1, 'fork-user/scoped-repo')
    }
    if (path === 'repos/parent-org/scoped-repo/pulls/2') {
      return makePr(2, 'fork-user/scoped-repo')
    }
    if (path === 'repos/upstream-org/scoped-repo/pulls/3') {
      return makePr(3, 'fork-user/scoped-repo')
    }
    throw new Error(`Unexpected API request: ${path}`)
  })
  try {
    const { gitCodeForgeProvider } = await import('./provider')
    const baseInput = {
      executionHostId: 'local' as const,
      repoPath: '/scoped-fork',
      branch: ''
    }

    // Skips remote lookup when detached with no linkedReviewUrl.
    requestedPaths.length = 0
    expect(await gitCodeForgeProvider.getReviewForBranch(baseInput)).toBeNull()
    expect(
      await gitCodeForgeProvider.getReviewForBranch({ ...baseInput, branch: '   ' })
    ).toBeNull()
    expect(requestedPaths).toEqual([])

    // Allows origin without querying fork parent.
    requestedPaths.length = 0
    expect(
      await gitCodeForgeProvider.getReviewForBranch({
        ...baseInput,
        linkedReviewUrl: 'https://gitcode.com/fork-user/scoped-repo/merge_requests/1'
      })
    ).toMatchObject({ url: 'https://gitcode.com/fork-user/scoped-repo/merge_requests/1' })
    expect(requestedPaths).toEqual(['repos/fork-user/scoped-repo/pulls/1'])

    // Allows origin-only fork parent.
    expect(
      await gitCodeForgeProvider.getReviewForBranch({
        ...baseInput,
        linkedReviewUrl: 'https://gitcode.com/parent-org/scoped-repo/merge_requests/2'
      })
    ).toMatchObject({ url: 'https://gitcode.com/parent-org/scoped-repo/merge_requests/2' })

    // Rejects an unrelated repository without issuing a PR API call for it.
    requestedPaths.length = 0
    await expect(
      gitCodeForgeProvider.getReviewForBranch({
        ...baseInput,
        linkedReviewUrl: 'https://gitcode.com/victim-org/private-repo/merge_requests/9'
      })
    ).rejects.toThrow('does not belong to this repository')
    expect(requestedPaths).not.toContain('repos/victim-org/private-repo/pulls/9')

    // Allows configured upstream remote and rejects unrelated repos without calling fork-parent API.
    upstreamRemote = 'https://gitcode.com/upstream-org/scoped-repo.git'
    expect(
      await gitCodeForgeProvider.getReviewForBranch({
        ...baseInput,
        linkedReviewUrl: 'https://gitcode.com/upstream-org/scoped-repo/merge_requests/3'
      })
    ).toMatchObject({ url: 'https://gitcode.com/upstream-org/scoped-repo/merge_requests/3' })

    requestedPaths.length = 0
    await expect(
      gitCodeForgeProvider.getReviewForBranch({
        ...baseInput,
        linkedReviewUrl: 'https://gitcode.com/victim-org/private-repo/merge_requests/9'
      })
    ).rejects.toThrow('does not belong to this repository')
    expect(requestedPaths).toEqual([])
  } finally {
    probe.mockRestore()
  }
})
