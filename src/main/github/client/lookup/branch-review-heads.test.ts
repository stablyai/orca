import { writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import type { resolveGitHubApiRepositoryCandidates } from '../../repositories/github-api-repository'
import type { lookupPRByBranchName } from './pr-branch-lookup'
import type { PullRequestLookupData } from './pull-request-lookup-data'
import type { readPullRequestSidebarQuery } from './pull-request-sidebar-query'
import {
  createLinkedWorktreeFixture,
  fixtureGit,
  FORK_URL,
  ORIGIN_URL,
  restoreGitConfigEnv,
  type LinkedWorktreeFixture
} from './tracked-upstream-worktrees.test-support'

const identity = vi.hoisted(() => {
  const byUrl: Record<string, { owner: string; repo: string; host: string }> = {
    'https://example.invalid/acme/app.git': { owner: 'acme', repo: 'app', host: 'github.com' },
    'https://example.invalid/fork/app.git': { owner: 'fork', repo: 'app', host: 'github.com' },
    'https://example.invalid/personal/app.git': {
      owner: 'personal',
      repo: 'app',
      host: 'github.com'
    }
  }
  const byRemote: Record<string, string> = {
    origin: 'https://example.invalid/acme/app.git',
    fork: 'https://example.invalid/fork/app.git',
    personal: 'https://example.invalid/personal/app.git'
  }
  return {
    forUrl: vi.fn(async (_repoPath: string, url: string) => byUrl[url] ?? null),
    forRemote: vi.fn(async (_repoPath: string, remote: string) => byUrl[byRemote[remote]] ?? null)
  }
})

// Owner/repo identity has its own caches; manual refresh must not reach them through this path.
vi.mock('../../repositories/github-api-repository-remote-probe', () => ({
  getGitHubApiRepositoryForRemoteUrl: identity.forUrl,
  getGitHubApiRepositoryForRemote: identity.forRemote
}))
const prLookup = vi.hoisted(() => ({
  byBranch: vi.fn<typeof lookupPRByBranchName>(),
  repositories: vi.fn<typeof resolveGitHubApiRepositoryCandidates>(),
  sidebar: vi.fn<typeof readPullRequestSidebarQuery>()
}))
vi.mock('../../repositories/github-api-repository', () => ({
  resolveGitHubApiRepositoryCandidates: prLookup.repositories
}))
vi.mock('./pr-branch-lookup', () => ({ lookupPRByBranchName: prLookup.byBranch }))
vi.mock('./pull-request-sidebar-query', () => ({ readPullRequestSidebarQuery: prLookup.sidebar }))
vi.mock('../../pull-requests/refresh/merged-pr-commit-membership', () => ({
  getMergedPRHeadRelationship: async () => 'unknown'
}))

import { resolvePRForBranchOutcome } from './branch-lookup-resolution'
import { getConfiguredPushHead, getTrackedUpstreamHead } from './branch-review-heads'
import {
  trackedUpstreamSnapshotCache,
  trackedUpstreamSnapshotGenerations,
  trackedUpstreamSnapshotInFlight
} from './tracked-upstream-cache'

const roots: string[] = []
const savedEnv = {
  global: process.env.GIT_CONFIG_GLOBAL,
  nosystem: process.env.GIT_CONFIG_NOSYSTEM
}
const acme = { owner: 'acme', repo: 'app', host: 'github.com' }
const fork = { owner: 'fork', repo: 'app', host: 'github.com' }
const personal = { owner: 'personal', repo: 'app', host: 'github.com' }
const noBranchPR = { data: null, dataRepo: null }
let fixture: LinkedWorktreeFixture

function lookupWorktreePR(worktreePath: string, userRefresh: boolean, fallbackPRNumber?: number) {
  return resolvePRForBranchOutcome({
    repoPath: worktreePath,
    branchName: 'feature',
    fallbackPRNumber,
    options: { userRefresh },
    localGitOptions: {},
    ghOptions: {},
    executionScope: 'fixture'
  })
}

beforeEach(async () => {
  trackedUpstreamSnapshotCache.clear()
  trackedUpstreamSnapshotInFlight.clear()
  trackedUpstreamSnapshotGenerations.clear()
  identity.forUrl.mockClear()
  identity.forRemote.mockClear()
  prLookup.byBranch.mockReset().mockResolvedValue(noBranchPR)
  prLookup.repositories.mockReset().mockResolvedValue({ candidates: [acme], headRepo: acme })
  prLookup.sidebar.mockReset()
  fixture = await createLinkedWorktreeFixture(roots)
})

afterEach(async () => {
  restoreGitConfigEnv(savedEnv)
  await removeTempDirs(roots.splice(0))
})

describe('GitHub PR lookup when the tracked remote is unresolved', () => {
  beforeEach(() => {
    const { worktreePath } = fixture
    fixtureGit(worktreePath, 'remote', 'add', 'foreign', '../foreign.git')
    fixtureGit(worktreePath, 'config', '--worktree', 'branch.feature.remote', 'foreign')
    fixtureGit(worktreePath, 'config', 'branch.feature.merge', 'refs/heads/remote-topic')
    fixtureGit(worktreePath, 'update-ref', 'refs/remotes/foreign/remote-topic', 'HEAD')
    fixtureGit(worktreePath, 'config', '--worktree', 'branch.feature.pushRemote', 'fork')
  })

  function pullRequest(
    baseRepo: typeof acme,
    state: 'OPEN' | 'MERGED',
    headRefName: string,
    headRepo = baseRepo
  ): PullRequestLookupData {
    return {
      number: 41,
      title: 'Fixture PR',
      state,
      url: `https://github.com/${baseRepo.owner}/app/pull/41`,
      updatedAt: '2026-01-01T00:00:00Z',
      mergeable: 'MERGEABLE',
      statusCheckRollup: [],
      checksUnavailable: false,
      stackMetadataChecked: true,
      headRefName,
      headDefaultBranchName: 'main',
      headRepositoryOwner: { login: headRepo.owner },
      headRepository: { name: headRepo.repo }
    }
  }

  it('does not rediscover a different branch’s PR from origin or a remembered number', async () => {
    const wrongPR = pullRequest(acme, 'OPEN', 'remote-topic')
    prLookup.byBranch.mockImplementation(async ({ headRepo, branchName }) =>
      headRepo?.owner === 'acme' && branchName === 'remote-topic'
        ? { data: wrongPR, dataRepo: acme }
        : noBranchPR
    )
    prLookup.sidebar.mockResolvedValue(wrongPR)

    await expect(lookupWorktreePR(fixture.worktreePath, true, 41)).resolves.toMatchObject({
      kind: 'no-pr'
    })
  })

  it('confirms a hidden merged push PR only in its observed base', async () => {
    const upstream = { ...acme, owner: 'upstream' }
    const collision = pullRequest(upstream, 'OPEN', 'remote-topic')
    const merged = pullRequest(acme, 'MERGED', 'feature', fork)
    prLookup.repositories.mockResolvedValue({ candidates: [upstream, acme], headRepo: acme })
    prLookup.byBranch.mockImplementation(async ({ headRepo }) =>
      headRepo?.owner === 'fork' ? { data: merged, dataRepo: acme } : noBranchPR
    )
    prLookup.sidebar.mockImplementation(async (baseRepo) =>
      baseRepo.owner === 'upstream' ? collision : merged
    )

    await expect(lookupWorktreePR(fixture.worktreePath, true, 41)).resolves.toMatchObject({
      kind: 'found',
      pr: { number: 41, state: 'merged', url: 'https://github.com/acme/app/pull/41' }
    })
  })
})

describe('GitHub branch review heads in linked worktrees', () => {
  it('resolves each worktree’s configured push head in either order and concurrently', async () => {
    const { repoPath, worktreePath } = fixture
    const linkedHead = {
      branch: { remoteName: 'fork', branchName: 'feature' },
      headRepo: fork,
      configuredPush: true
    }
    const mainHead = {
      branch: { remoteName: 'origin', branchName: 'feature' },
      headRepo: acme,
      configuredPush: true
    }
    await expect(getConfiguredPushHead(worktreePath, 'feature', null, {})).resolves.toEqual(
      linkedHead
    )
    await expect(getConfiguredPushHead(repoPath, 'feature', null, {})).resolves.toEqual(mainHead)
    trackedUpstreamSnapshotCache.clear()
    await expect(
      Promise.all([
        getConfiguredPushHead(repoPath, 'feature', null, {}),
        getConfiguredPushHead(worktreePath, 'feature', null, {})
      ])
    ).resolves.toEqual([mainHead, linkedHead])
    expect(identity.forUrl).toHaveBeenCalledWith(worktreePath, FORK_URL, null, {})
    expect(identity.forUrl).toHaveBeenCalledWith(repoPath, ORIGIN_URL, null, {})
  })

  it('resolves each worktree’s tracked upstream head', async () => {
    const { repoPath, worktreePath } = fixture
    await expect(getTrackedUpstreamHead(repoPath, 'feature', null, {}, acme)).resolves.toBeNull()
    await expect(getTrackedUpstreamHead(worktreePath, 'feature', null, {}, acme)).resolves.toEqual({
      branch: { remoteName: 'fork', branchName: 'feature' },
      headRepo: fork
    })
  })

  it('uses the updated tracked head on manual refresh while ordinary reads stay warm', async () => {
    const { worktreePath, globalConfigPath } = fixture
    fixtureGit(
      worktreePath,
      'remote',
      'add',
      'personal',
      'https://example.invalid/personal/app.git'
    )
    fixtureGit(worktreePath, 'config', '--local', '--unset', 'branch.feature.remote')
    fixtureGit(worktreePath, 'config', '--worktree', '--unset', 'branch.feature.remote')
    fixtureGit(worktreePath, 'update-ref', 'refs/remotes/fork/feature', 'HEAD')
    fixtureGit(worktreePath, 'update-ref', 'refs/remotes/personal/feature', 'HEAD')
    await writeFile(globalConfigPath, '[branch "feature"]\n\tremote = fork\n')

    await prLookup.byBranch.withImplementation(
      async ({ headRepo, branchName }) => {
        if (branchName !== 'feature' || !headRepo || headRepo.owner === 'acme') {
          return { data: null, dataRepo: null }
        }
        const number = headRepo.owner === 'personal' ? 42 : 41
        return {
          data: {
            number,
            title: 'Fixture PR',
            state: 'OPEN',
            url: `https://github.com/acme/app/pull/${number}`,
            updatedAt: '2026-01-01T00:00:00Z',
            mergeable: 'MERGEABLE',
            statusCheckRollup: [],
            headRefName: branchName
          },
          dataRepo: acme
        }
      },
      async () => {
        const cached = { kind: 'found', pr: { number: 41, headRepo: fork } }
        await expect(lookupWorktreePR(worktreePath, false)).resolves.toMatchObject(cached)
        await writeFile(globalConfigPath, '[branch "feature"]\n\tremote = personal\n')
        await expect(lookupWorktreePR(worktreePath, false)).resolves.toMatchObject(cached)
        identity.forRemote.mockClear()
        await expect(lookupWorktreePR(worktreePath, true)).resolves.toMatchObject({
          kind: 'found',
          pr: { number: 42, headRepo: personal }
        })
        expect(identity.forRemote.mock.calls).toEqual([[worktreePath, 'personal', undefined, {}]])
        expect(identity.forUrl).not.toHaveBeenCalled()
      }
    )
  })

  it('re-reads branch config on manual refresh without bypassing owner/repo identity', async () => {
    const { worktreePath, globalConfigPath } = fixture
    const personalUrl = 'https://example.invalid/personal/app.git'
    fixtureGit(worktreePath, 'remote', 'add', 'personal', personalUrl)
    await expect(lookupWorktreePR(worktreePath, false)).resolves.toMatchObject({ kind: 'no-pr' })
    await writeFile(globalConfigPath, '[branch "feature"]\n\tpushRemote = personal\n')
    prLookup.byBranch.mockClear()
    await expect(lookupWorktreePR(worktreePath, false)).resolves.toMatchObject({ kind: 'no-pr' })
    expect(prLookup.byBranch.mock.calls.map(([request]) => request.headRepo?.owner)).toEqual([
      'acme',
      'fork'
    ])
    prLookup.byBranch.mockClear()
    identity.forUrl.mockClear()
    identity.forRemote.mockClear()

    await expect(lookupWorktreePR(worktreePath, true)).resolves.toMatchObject({ kind: 'no-pr' })
    expect(prLookup.byBranch.mock.calls.map(([request]) => request.headRepo?.owner)).toEqual([
      'acme',
      'fork',
      'personal'
    ])
    // Same arguments as a non-refresh call: no force reaches the identity probes.
    expect(identity.forRemote.mock.calls).toEqual([[worktreePath, 'fork', undefined, {}]])
    expect(identity.forUrl.mock.calls).toEqual([[worktreePath, personalUrl, undefined, {}]])
  })
})
