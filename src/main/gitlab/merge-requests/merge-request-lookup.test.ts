import { writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import {
  createLinkedWorktreeFixture,
  fixtureGit,
  FORK_URL,
  ORIGIN_URL,
  restoreGitConfigEnv,
  type LinkedWorktreeFixture
} from '../../github/client/lookup/tracked-upstream-worktrees.test-support'
import type { GitLabBranchReview } from './branch-review-discovery'

const glab = vi.hoisted(() => ({
  resolveReviewSourceProject: vi.fn(async ({ urls }: { repoPath: string; urls: string[] }) => {
    const fork = urls[0]?.includes('/fork/') === true
    return {
      id: fork ? 2 : 1,
      project: { host: 'gitlab.example', path: fork ? 'fork/app' : 'acme/app' }
    }
  }),
  exec: vi.fn(async (_args: string[]) => ({
    stdout: JSON.stringify({ iid: 7, title: 'Example change', state: 'opened', sha: 'abc' })
  }))
}))

const discovery = vi.hoisted(() => {
  const state: {
    candidate: GitLabBranchReview | null
    mrCommitIds: string[] | null
    commitPageReads: number
    defaultBranch: string | null
  } = { candidate: null, mrCommitIds: [], commitPageReads: 0, defaultBranch: null }
  return state
})

// Only glab/network seams are faked; the review source comes from real Git in real worktrees.
vi.mock('../projects/gitlab-known-host-probe', () => ({
  getGlabKnownHosts: async () => ['gitlab.example']
}))
vi.mock('../projects/gitlab-project-ref-resolution', () => ({
  getProjectRef: async () => ({ host: 'gitlab.example', path: 'acme/app' }),
  glabHostnameArgs: () => [],
  glabRepoExecOptions: () => ({})
}))
vi.mock('../requests/glab-request-admission', () => ({
  acquire: async () => {},
  release: () => {},
  glabApiWithHeaders: async () => {
    discovery.commitPageReads += 1
    if (discovery.mrCommitIds === null) {
      throw new Error('glab: HTTP 502')
    }
    return {
      body: JSON.stringify(discovery.mrCommitIds.map((id) => ({ id }))),
      headers: { 'x-next-page': '' }
    }
  }
}))
vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: glab.exec
}))
vi.mock('./branch-review-source', () => ({
  resolveReviewSourceProject: glab.resolveReviewSourceProject
}))
vi.mock('./branch-review-discovery', () => ({
  createGitLabBranchDiscovery: () => async () => discovery.candidate
}))
vi.mock('../../source-control/repo-default-branch', () => ({
  getRepoDefaultBranchName: async () => 'main',
  getRemoteHeadBranchName: async () => 'main',
  shouldHideNonOpenReviewOnDefaultBranch: async (input: { state: string; branchName: string }) =>
    input.state !== 'opened' && input.branchName === discovery.defaultBranch
}))

import {
  trackedUpstreamSnapshotCache,
  trackedUpstreamSnapshotGenerations,
  trackedUpstreamSnapshotInFlight
} from '../../github/client/lookup/tracked-upstream-cache'
import { getMergeRequestForBranch } from './merge-request-lookup'

const roots: string[] = []
const savedEnv = {
  global: process.env.GIT_CONFIG_GLOBAL,
  nosystem: process.env.GIT_CONFIG_NOSYSTEM
}
let fixture: LinkedWorktreeFixture

function sourceUrlsFor(repoPath: string): string[][] {
  return glab.resolveReviewSourceProject.mock.calls
    .filter(([args]) => args.repoPath === repoPath)
    .map(([args]) => args.urls)
}

beforeEach(() => {
  trackedUpstreamSnapshotCache.clear()
  trackedUpstreamSnapshotInFlight.clear()
  trackedUpstreamSnapshotGenerations.clear()
  glab.resolveReviewSourceProject.mockClear()
  glab.exec.mockReset()
  discovery.mrCommitIds = []
  discovery.candidate = null
  discovery.commitPageReads = 0
  discovery.defaultBranch = null
})

afterEach(async () => {
  restoreGitConfigEnv(savedEnv)
  await removeTempDirs(roots.splice(0))
})

describe('GitLab MR lookup source in linked worktrees', () => {
  beforeEach(async () => {
    fixture = await createLinkedWorktreeFixture(roots)
  })

  it('uses each worktree’s own review source, concurrently', async () => {
    const { repoPath, worktreePath } = fixture
    await expect(
      Promise.all([
        getMergeRequestForBranch(worktreePath, 'feature'),
        getMergeRequestForBranch(repoPath, 'feature')
      ])
    ).resolves.toEqual([null, null])
    expect(sourceUrlsFor(worktreePath)[0]).toEqual([FORK_URL])
    expect(sourceUrlsFor(repoPath)).toEqual([[ORIGIN_URL]])
  })

  it('re-reads the review source on user refresh', async () => {
    const { worktreePath, globalConfigPath } = fixture
    await getMergeRequestForBranch(worktreePath, 'feature')
    await writeFile(globalConfigPath, '[branch "feature"]\n\tpushRemote = origin\n')
    glab.resolveReviewSourceProject.mockClear()

    await getMergeRequestForBranch(worktreePath, 'feature')
    expect(sourceUrlsFor(worktreePath)[0]).toEqual([FORK_URL])
    glab.resolveReviewSourceProject.mockClear()
    await getMergeRequestForBranch(worktreePath, 'feature', null, null, { userRefresh: true })
    expect(sourceUrlsFor(worktreePath)[0]).toEqual([ORIGIN_URL])
  })

  function discoverClosedMR(
    headSha: string,
    viewerId?: number,
    state: 'closed' | 'merged' = 'closed'
  ): void {
    const closed = { iid: 9, state, source_branch: 'feature', updated_at: '2026-05-22' }
    discovery.candidate = { ...closed, source_project_id: 1, target_project_id: 1 }
    const reply = { stdout: JSON.stringify({ ...discovery.candidate, title: 'Old', sha: headSha }) }
    glab.exec.mockImplementation(async (args: string[]) =>
      args.some((arg) => arg.includes('merge_requests/9?'))
        ? reply
        : { stdout: JSON.stringify(args.at(-1) === 'user' ? { id: viewerId } : {}) }
    )
  }

  it('drops an implicit closed MR once the branch moved past it', async () => {
    const [olderHead, closedHead, newerHead] = ['1', '2', '3'].map((digit) => digit.repeat(40))
    discoverClosedMR(closedHead)
    discovery.mrCommitIds = [olderHead, closedHead]
    const lookup = (currentHeadOid: string) =>
      getMergeRequestForBranch(fixture.repoPath, 'feature', null, null, { currentHeadOid })

    await expect(lookup(newerHead)).resolves.toBeNull()
    await expect(lookup(closedHead)).resolves.toMatchObject({ number: 9, state: 'closed' })
    // A head behind the MR is one of its commits, as a merged MR allows.
    await expect(lookup(olderHead)).resolves.toMatchObject({ number: 9, state: 'closed' })
  })

  it('shows the closed MR when its commit list cannot be read', async () => {
    discoverClosedMR('4'.repeat(40))
    discovery.mrCommitIds = null

    await expect(
      getMergeRequestForBranch(fixture.repoPath, 'feature', null, null, {
        currentHeadOid: '5'.repeat(40)
      })
    ).resolves.toMatchObject({ number: 9, state: 'closed' })
  })

  it('adds no glab reads to a warm closed-MR poll', async () => {
    const [closedHead, newerHead] = ['6', '7'].map((digit) => digit.repeat(40))
    discoverClosedMR(closedHead, 5)
    discovery.mrCommitIds = [closedHead]
    const lookup = (userRefresh?: boolean) =>
      getMergeRequestForBranch(fixture.repoPath, 'feature', null, null, {
        currentHeadOid: newerHead,
        userRefresh
      })
    await expect(lookup(true)).resolves.toBeNull()
    glab.exec.mockClear()
    discovery.commitPageReads = 0

    await expect(lookup()).resolves.toBeNull()
    await expect(lookup()).resolves.toBeNull()
    // Only the MR view itself; the viewer and commit list are reused.
    expect(glab.exec).toHaveBeenCalledTimes(2)
    expect(discovery.commitPageReads).toBe(0)
  })

  it('hides a completed MR on the default branch without reading its commits or the viewer', async () => {
    const [closedHead, newerHead] = ['8', '9'].map((digit) => digit.repeat(40))
    discovery.defaultBranch = 'feature'
    discovery.mrCommitIds = Array.from({ length: 10_000 }, (_, index) =>
      index.toString(16).padStart(40, '0')
    )
    for (const state of ['closed', 'merged'] as const) {
      discoverClosedMR(closedHead, 5, state)
      for (const userRefresh of [false, true]) {
        await expect(
          getMergeRequestForBranch(fixture.repoPath, 'feature', null, null, {
            currentHeadOid: newerHead,
            userRefresh
          })
        ).resolves.toBeNull()
      }
    }
    // Only the MR view per lookup: no `glab api user` and no commit pages.
    expect(glab.exec.mock.calls.map(([args]) => args.at(-1))).toEqual(
      Array(4).fill('projects/acme%2Fapp/merge_requests/9?with_merge_status_recheck=true')
    )
    expect(discovery.commitPageReads).toBe(0)
  })

  it('keeps a closed MR at the linked worktree tip when no head is supplied', async () => {
    fixtureGit(fixture.worktreePath, 'commit', '--quiet', '--allow-empty', '-m', 'feature work')
    discoverClosedMR(fixtureGit(fixture.worktreePath, 'rev-parse', 'HEAD'))

    await expect(getMergeRequestForBranch(fixture.repoPath, 'feature')).resolves.toMatchObject({
      number: 9,
      state: 'closed'
    })
  })
})

describe('GitLab MR lookup project provenance', () => {
  it('stamps the merge request with the project it was read from', async () => {
    const mr = await getMergeRequestForBranch('/repo', 'feature', 7)

    expect(glab.exec.mock.calls[0]?.[0]).toContain(
      'projects/acme%2Fapp/merge_requests/7?with_merge_status_recheck=true'
    )
    expect(mr?.projectRef).toEqual({ host: 'gitlab.example', path: 'acme/app' })
  })
})
