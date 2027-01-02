import { writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as GitExecFile from '../../../git/command-runner/git-exec-file'
import type { GitExecOptions } from '../../../git/command-runner/git-exec-options'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import {
  createLinkedWorktreeFixture,
  fixtureGit,
  FORK_URL,
  ORIGIN_URL,
  restoreGitConfigEnv,
  type LinkedWorktreeFixture
} from './tracked-upstream-worktrees.test-support'

const gitCalls = vi.hoisted((): { args: string[]; cwd: string }[] => [])

vi.mock('../../../git/command-runner/git-exec-file', async (importOriginal) => {
  const actual = await importOriginal<typeof GitExecFile>()
  return {
    ...actual,
    gitExecFileAsync: (args: string[], options: GitExecOptions) => {
      gitCalls.push({ args, cwd: options.cwd })
      return actual.gitExecFileAsync(args, options)
    }
  }
})

import { secondaryHeadReaders } from './branch-review-heads'
import {
  getReviewBranchSource,
  getTrackedUpstreamBranch,
  getUntrackedPushRemoteNames
} from './tracked-upstream-branch'
import {
  reviewBranchSourceSnapshotStore,
  trackedUpstreamSnapshotCache,
  trackedUpstreamSnapshotGenerations,
  trackedUpstreamSnapshotInFlight
} from './tracked-upstream-cache'

const roots: string[] = []
const savedEnv = {
  global: process.env.GIT_CONFIG_GLOBAL,
  nosystem: process.env.GIT_CONFIG_NOSYSTEM
}
let fixture: LinkedWorktreeFixture

function callsIn(cwd: string): string[] {
  return gitCalls.filter((call) => call.cwd === cwd).map((call) => call.args.slice(0, 2).join(' '))
}

beforeEach(async () => {
  trackedUpstreamSnapshotCache.clear()
  trackedUpstreamSnapshotInFlight.clear()
  trackedUpstreamSnapshotGenerations.clear()
  reviewBranchSourceSnapshotStore.cache.clear()
  reviewBranchSourceSnapshotStore.inFlight.clear()
  reviewBranchSourceSnapshotStore.generations.clear()
  fixture = await createLinkedWorktreeFixture(roots)
  gitCalls.length = 0
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
  restoreGitConfigEnv(savedEnv)
  await removeTempDirs(roots.splice(0))
})

const mainSource = { remoteName: 'origin', urls: [ORIGIN_URL], branchName: 'feature' }
const linkedSource = { remoteName: 'fork', urls: [FORK_URL], branchName: 'feature' }

describe('tracked upstream lookups follow each linked worktree’s effective config', () => {
  it('resolves each worktree’s own upstream and review source, main first', async () => {
    const { repoPath, worktreePath } = fixture
    await expect(getTrackedUpstreamBranch(repoPath, 'feature')).resolves.toEqual({
      remoteName: 'origin',
      branchName: 'feature'
    })
    await expect(getReviewBranchSource(repoPath, 'feature')).resolves.toEqual(mainSource)
    await expect(getTrackedUpstreamBranch(worktreePath, 'feature')).resolves.toEqual({
      remoteName: 'fork',
      branchName: 'feature'
    })
    await expect(getReviewBranchSource(worktreePath, 'feature')).resolves.toEqual(linkedSource)
  })

  it('keeps a slashed remote name instead of splitting the upstream at the first slash', async () => {
    const { repoPath } = fixture
    fixtureGit(repoPath, 'remote', 'add', 'team/origin', FORK_URL)
    fixtureGit(repoPath, 'branch', 'topic')
    fixtureGit(repoPath, 'config', 'branch.topic.remote', 'team/origin')
    fixtureGit(repoPath, 'config', 'branch.topic.merge', 'refs/heads/topic')
    await expect(getTrackedUpstreamBranch(repoPath, 'topic')).resolves.toEqual({
      remoteName: 'team/origin',
      branchName: 'topic'
    })
    await expect(getTrackedUpstreamBranch(repoPath, 'feature')).resolves.toEqual({
      remoteName: 'origin',
      branchName: 'feature'
    })
  })

  it('re-probes only the worktree whose own config.worktree changed', async () => {
    const { repoPath, worktreePath } = fixture
    await getReviewBranchSource(repoPath, 'feature')
    await getReviewBranchSource(worktreePath, 'feature')
    fixtureGit(worktreePath, 'config', '--worktree', 'branch.feature.pushRemote', 'origin')
    gitCalls.length = 0

    await expect(getReviewBranchSource(repoPath, 'feature')).resolves.toEqual(mainSource)
    expect(gitCalls).toEqual([])
    const changed = await getReviewBranchSource(worktreePath, 'feature')
    expect(changed.remoteName).toBe('origin')
    expect(callsIn(worktreePath)).toEqual(['config --list', 'remote -v'])
  })

  it.each([
    { pushDefault: 'simple', expected: { ...mainSource, pushBranchName: null } },
    { pushDefault: 'upstream', expected: { ...mainSource, pushBranchName: null } },
    { pushDefault: 'tracking', expected: { ...mainSource, pushBranchName: null } },
    { pushDefault: 'current', expected: mainSource },
    { pushDefault: 'simple', pushRemote: 'fork', expected: linkedSource },
    { pushDefault: 'simple', pushRemote: ORIGIN_URL, expected: mainSource }
  ])(
    'claims a push head for two merge values only where Git would push ($pushDefault, pushRemote $pushRemote)',
    async ({ pushDefault, pushRemote, expected }) => {
      const { repoPath } = fixture
      fixtureGit(repoPath, 'config', 'branch.feature.merge', 'refs/heads/other')
      fixtureGit(repoPath, 'config', '--add', 'branch.feature.merge', 'refs/heads/feature')
      fixtureGit(repoPath, 'config', 'push.default', pushDefault)
      if (pushRemote) {
        fixtureGit(repoPath, 'config', 'branch.feature.pushRemote', pushRemote)
      }
      await expect(getReviewBranchSource(repoPath, 'feature')).resolves.toEqual(expected)
    }
  )

  it('invalidates cached review sources immediately when global gitconfig changes', async () => {
    const { repoPath, globalConfigPath } = fixture
    await expect(getReviewBranchSource(repoPath, 'feature')).resolves.toEqual(mainSource)

    await writeFile(globalConfigPath, '[push]\n\tdefault = nothing\n')
    await expect(getReviewBranchSource(repoPath, 'feature')).resolves.toEqual({
      ...mainSource,
      pushBranchName: null
    })
  })

  it('keeps local invalidation, join coalescing, and 30s TTL without global signing', async () => {
    const { repoPath } = fixture
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.stubEnv('GIT_CONFIG_COUNT', '1')
    vi.stubEnv('GIT_CONFIG_KEY_0', 'orca.test')
    vi.stubEnv('GIT_CONFIG_VALUE_0', '1')
    vi.advanceTimersByTime(10_000)

    const [first, second] = await Promise.all([
      getReviewBranchSource(repoPath, 'feature'),
      getReviewBranchSource(repoPath, 'feature')
    ])
    expect(first).toEqual(mainSource)
    expect(second).toEqual(mainSource)
    expect(callsIn(repoPath)).toEqual(['config --list', 'remote -v'])

    gitCalls.length = 0
    fixtureGit(repoPath, 'config', 'branch.feature.pushRemote', 'fork')
    await expect(getReviewBranchSource(repoPath, 'feature')).resolves.toEqual(linkedSource)
    expect(callsIn(repoPath)).toEqual(['config --list', 'remote -v'])

    gitCalls.length = 0
    vi.advanceTimersByTime(15_000)
    await expect(getReviewBranchSource(repoPath, 'feature')).resolves.toEqual(linkedSource)
    expect(callsIn(repoPath)).toHaveLength(0)

    vi.advanceTimersByTime(20_000)
    await expect(getReviewBranchSource(repoPath, 'feature')).resolves.toEqual(linkedSource)
    expect(callsIn(repoPath)).toEqual(['config --list', 'remote -v'])
  })

  it('reuses a review source snapshot across non-local branches without for-each-ref', async () => {
    const { repoPath } = fixture
    await expect(getReviewBranchSource(repoPath, 'deleted-a')).resolves.toEqual({
      remoteName: 'origin',
      urls: [ORIGIN_URL],
      branchName: 'deleted-a',
      pushBranchName: null
    })
    expect(callsIn(repoPath)).toEqual(['config --list', 'remote -v'])

    gitCalls.length = 0
    await expect(getReviewBranchSource(repoPath, 'deleted-b')).resolves.toEqual({
      remoteName: 'origin',
      urls: [ORIGIN_URL],
      branchName: 'deleted-b',
      pushBranchName: null
    })
    await expect(getReviewBranchSource(repoPath, 'deleted-a')).resolves.toEqual({
      remoteName: 'origin',
      urls: [ORIGIN_URL],
      branchName: 'deleted-a',
      pushBranchName: null
    })
    expect(callsIn(repoPath)).toEqual([])
  })

  it('skips for-each-ref when cached review config proves a branch is untracked', async () => {
    const { repoPath } = fixture
    fixtureGit(repoPath, 'branch', 'untracked-branch')

    await expect(getReviewBranchSource(repoPath, 'untracked-branch')).resolves.toEqual({
      remoteName: 'origin',
      urls: [ORIGIN_URL],
      branchName: 'untracked-branch',
      pushBranchName: null
    })
    gitCalls.length = 0

    await expect(getTrackedUpstreamBranch(repoPath, 'untracked-branch')).resolves.toBeNull()
    await expect(getUntrackedPushRemoteNames(repoPath, 'untracked-branch')).resolves.toEqual([
      'origin',
      'fork'
    ])
    expect(callsIn(repoPath)).toEqual([])

    fixtureGit(repoPath, 'config', 'branch.untracked-branch.remote', 'fork')
    fixtureGit(repoPath, 'config', 'branch.untracked-branch.merge', 'refs/heads/untracked-branch')
    await expect(getTrackedUpstreamBranch(repoPath, 'untracked-branch')).resolves.toEqual({
      remoteName: 'fork',
      branchName: 'untracked-branch'
    })
    expect(callsIn(repoPath)).toEqual([
      'for-each-ref --format=%(refname)%00%(upstream)%00%(upstream:remotename)'
    ])
  })

  it('resolves untracked fork heads across loose, packed, origin, and symref refs', async () => {
    const { repoPath } = fixture
    fixtureGit(repoPath, 'remote', 'set-url', 'origin', 'https://github.com/acme/app.git')
    fixtureGit(repoPath, 'remote', 'set-url', 'fork', 'https://github.com/fork/app.git')
    fixtureGit(repoPath, 'remote', 'add', 'other', 'https://github.com/other/app.git')
    fixtureGit(repoPath, 'config', 'commit.gpgsign', 'false')
    fixtureGit(repoPath, 'config', 'tag.gpgsign', 'false')
    fixtureGit(repoPath, 'checkout', '--quiet', '-b', 'untracked-topic')
    const initialTip = fixtureGit(repoPath, 'rev-parse', 'HEAD')
    fixtureGit(repoPath, 'update-ref', 'refs/remotes/fork/untracked-topic', initialTip)
    fixtureGit(repoPath, 'tag', '-a', 'v1', '-m', 'annotated tag for peeled line')

    const originRepo = { owner: 'acme', repo: 'app' }
    const readUntrackedHead = (branch: string) =>
      secondaryHeadReaders([repoPath, branch, null, {}], originRepo, false)[2]()

    await expect(readUntrackedHead('untracked-topic')).resolves.toEqual({
      branch: { remoteName: 'fork', branchName: 'untracked-topic' },
      headRepo: { owner: 'fork', repo: 'app', host: 'github.com' }
    })

    fixtureGit(repoPath, 'pack-refs', '--all')
    await expect(readUntrackedHead('untracked-topic')).resolves.toEqual({
      branch: { remoteName: 'fork', branchName: 'untracked-topic' },
      headRepo: { owner: 'fork', repo: 'app', host: 'github.com' }
    })

    fixtureGit(repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'advance branch')
    const advancedTip = fixtureGit(repoPath, 'rev-parse', 'HEAD')
    fixtureGit(repoPath, 'update-ref', 'refs/remotes/fork/untracked-topic', advancedTip)
    fixtureGit(repoPath, 'pack-refs', '--all')
    await expect(readUntrackedHead('untracked-topic')).resolves.toEqual({
      branch: { remoteName: 'fork', branchName: 'untracked-topic' },
      headRepo: { owner: 'fork', repo: 'app', host: 'github.com' }
    })

    fixtureGit(repoPath, 'update-ref', 'refs/remotes/origin/untracked-topic', advancedTip)
    await expect(readUntrackedHead('untracked-topic')).resolves.toBeNull()

    fixtureGit(repoPath, 'update-ref', '-d', 'refs/remotes/origin/untracked-topic')
    fixtureGit(repoPath, 'branch', 'sym-topic', advancedTip)
    fixtureGit(
      repoPath,
      'symbolic-ref',
      'refs/remotes/fork/sym-topic',
      'refs/remotes/fork/untracked-topic'
    )
    await expect(readUntrackedHead('sym-topic')).resolves.toEqual({
      branch: { remoteName: 'fork', branchName: 'sym-topic' },
      headRepo: { owner: 'fork', repo: 'app', host: 'github.com' }
    })
  })
})
