import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitCapability } from '../../shared/git/commands/git-capability-cache'
import * as gitRunner from '../git/command-runner/git-exec-file'
import { getLocalGitCapabilityCache } from '../git/command-runner/host-routing/git-capability-state'
import { mergedReviewHeadIsEquivalent } from './merged-review-head-equivalence'
import {
  configureRenormalizingCleanFilter,
  configureWorkingTreeMergeDriver,
  createReviewFixtureRepo,
  squashMergedReviewOnNewerBase,
  type ReviewFixtureRepo
} from './merged-review-head-equivalence.test-support'

let repo: ReviewFixtureRepo

function isEquivalent(headOid: string, reviewHeadOid: string, repoPath = repo.root) {
  return mergedReviewHeadIsEquivalent({
    repoPath,
    localGitOptions: {},
    reviewHeadOid,
    baseBranchName: 'main',
    headOid
  })
}

beforeEach(async () => {
  repo = await createReviewFixtureRepo()
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  getLocalGitCapabilityCache().clear()
  await repo.remove()
})

describe('mergedReviewHeadIsEquivalent', () => {
  it('proves a local commit equal to a review built on a newer base', async () => {
    const { head, reviewHead } = await squashMergedReviewOnNewerBase(repo, {
      'feature.txt': 'after\n'
    })

    await expect(isEquivalent(head, reviewHead)).resolves.toBe(true)
  })

  it.each<[string, GitCapability[]]>([
    ['without merge-tree --merge-base', ['merge-tree-merge-base']],
    ['without merge-tree --write-tree', ['merge-tree-write-tree']]
  ])('proves a review built on a newer base %s', async (_label, unsupported) => {
    const { head, reviewHead } = await squashMergedReviewOnNewerBase(repo, {
      'feature.txt': 'after\n'
    })
    for (const capability of unsupported) {
      getLocalGitCapabilityCache().rememberUnsupported(capability)
    }

    await expect(isEquivalent(head, reviewHead)).resolves.toBe(true)
  })

  it('still proves a review built on an older base than the local commit', async () => {
    const { git, commit } = repo
    git(['checkout', '-qb', 'review'])
    const reviewHead = await commit({ 'feature.txt': 'after\n' }, 'review change')
    git(['checkout', '-q', 'main'])
    const newerBase = await commit({ 'other.txt': 'two\n' }, 'unrelated main change')
    git(['checkout', '-qb', 'work'])
    const head = await commit({ 'feature.txt': 'after\n' }, 'same change, newer base')
    git(['update-ref', 'refs/remotes/origin/main', newerBase])

    await expect(isEquivalent(head, reviewHead)).resolves.toBe(true)
  })

  it('rejects a local commit that holds work beyond a review built on a newer base', async () => {
    const { head, reviewHead } = await squashMergedReviewOnNewerBase(repo, {
      'feature.txt': 'after\n',
      'extra.txt': 'unpublished\n'
    })

    await expect(isEquivalent(head, reviewHead)).resolves.toBe(false)
  })

  it('never lets a configured merge driver fake the local tree', async () => {
    // Both sides touch feature.txt, so a merge-tree proof would hand it to the driver.
    const { head, reviewHead } = await squashMergedReviewOnNewerBase(
      repo,
      { 'feature.txt': 'unpublished\n' },
      { 'feature.txt': 'main\n' }
    )
    await configureWorkingTreeMergeDriver(repo, 'unpublished\n')

    await expect(isEquivalent(head, reviewHead)).resolves.toBe(false)
  })

  it.each(['2', 'true'])(
    'never lets a renormalizing clean filter fake the local tree (merge.renormalize=%j)',
    async (renormalize) => {
      const { head, reviewHead } = await squashMergedReviewOnNewerBase(
        repo,
        { 'feature.txt': 'unpublished\n' },
        { 'feature.txt': 'main\n' }
      )
      await configureRenormalizingCleanFilter(repo, 'unpublished\n', renormalize)

      await expect(isEquivalent(head, reviewHead)).resolves.toBe(false)
    }
  )

  it('still proves an exact rebase without merge-tree when a merge driver is configured', async () => {
    const { head, reviewHead } = await squashMergedReviewOnNewerBase(repo, {
      'feature.txt': 'after\n'
    })
    await configureWorkingTreeMergeDriver(repo, 'after\n')
    const gitSpy = vi.spyOn(gitRunner, 'gitExecFileAsync')

    await expect(isEquivalent(head, reviewHead)).resolves.toBe(true)
    expect(gitSpy.mock.calls.filter(([argv]) => argv[0] === 'merge-tree')).toEqual([])
  })

  it.each([
    ['with a merge driver configured', true],
    ['without a merge driver', false]
  ])(
    'keeps proving the next remote base after one shares no history with the review (%s)',
    async (_label, withDriver) => {
      const { git, commit } = repo
      const upstreamRoot = git(['rev-parse', 'HEAD'])
      // origin/main is an unrelated history that HEAD merged in; the review never saw it.
      git(['checkout', '-q', '--orphan', 'origin-root'])
      git(['rm', '-rqf', '.'])
      const originRoot = await commit({ 'origin.txt': 'origin\n' }, 'origin root')
      git(['checkout', '-q', 'main'])
      git(['merge', '-q', '--allow-unrelated-histories', '--no-edit', originRoot])
      const joined = git(['rev-parse', 'HEAD'])
      git(['checkout', '-qb', 'review', upstreamRoot])
      const reviewHead = await commit({ 'feature.txt': 'after\n' }, 'review change')
      git(['checkout', '-q', 'main'])
      const upstreamTip = await commit({ 'feature.txt': 'after\n' }, 'squash merge')
      git(['checkout', '-qb', 'work', joined])
      const head = await commit({ 'feature.txt': 'after\n' }, 'local change')
      git(['update-ref', 'refs/remotes/origin/main', originRoot])
      git(['update-ref', 'refs/remotes/upstream/main', upstreamTip])
      if (withDriver) {
        await configureWorkingTreeMergeDriver(repo, 'unused\n')
      }

      await expect(isEquivalent(head, reviewHead)).resolves.toBe(true)
    }
  )

  it('never lazy-fetches a review head missing from a partial clone', async () => {
    const { reviewHead } = await squashMergedReviewOnNewerBase(repo, { 'feature.txt': 'after\n' })
    // The review head stays only on the server, like a commit built through the host's API.
    repo.git(['branch', '-qD', 'review'])
    repo.git(['config', 'uploadpack.allowFilter', 'true'])
    repo.git(['config', 'uploadpack.allowAnySHA1InWant', 'true'])
    const clone = join(repo.root, '.partial-clone')
    // Fixture setup alone may use the file transport.
    execFileSync(
      'git',
      ['clone', '-q', '--filter=blob:none', '--no-local', `file://${repo.root}`, clone],
      { stdio: 'pipe', env: { ...process.env, GIT_ALLOW_PROTOCOL: 'file' } }
    )
    // Checks run with no transport at all and without user or system config, so even Git
    // before 2.45 (which ignores GIT_NO_LAZY_FETCH) cannot fetch the review head here.
    const cloneGit = (args: string[]) =>
      execFileSync('git', args, {
        cwd: clone,
        stdio: 'pipe',
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_NO_LAZY_FETCH: '1',
          GIT_ALLOW_PROTOCOL: '',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1'
        }
      }).trim()
    const head = cloneGit(['rev-parse', 'origin/work'])
    // Settings that would let a lazy fetch through unless the proof forces its own offline env.
    cloneGit(['config', 'protocol.file.allow', 'always'])
    vi.stubEnv('GIT_ALLOW_PROTOCOL', 'file')
    vi.stubEnv('GIT_NO_LAZY_FETCH', undefined)

    await expect(isEquivalent(head, reviewHead, clone)).resolves.toBe(false)
    vi.unstubAllEnvs()
    expect(() => cloneGit(['cat-file', '-e', `${reviewHead}^{commit}`])).toThrow()
  })

  it('rejects an earlier merged review on a reused branch name', async () => {
    const { git, commit } = repo
    git(['checkout', '-qb', 'review'])
    const reviewHead = await commit({ 'feature.txt': 'old review\n' }, 'old review')
    git(['checkout', '-q', 'main'])
    git([
      'update-ref',
      'refs/remotes/origin/main',
      await commit({ 'feature.txt': 'old review\n' }, 'sq')
    ])
    git(['checkout', '-qb', 'work'])
    const head = await commit({ 'other.txt': 'new work\n' }, 'new work on reused name')
    const gitSpy = vi.spyOn(gitRunner, 'gitExecFileAsync')

    await expect(isEquivalent(head, reviewHead)).resolves.toBe(false)
    // The old review forked inside HEAD's base, so no second merge-tree retries the same proof.
    expect(gitSpy.mock.calls.filter(([argv]) => argv.includes('--merge-base'))).toEqual([])
  })
})
