import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitCapability } from '../../shared/git/commands/git-capability-cache'
import * as gitRunner from '../git/command-runner/git-exec-file'
import { getLocalGitCapabilityCache } from '../git/command-runner/host-routing/git-capability-state'
import { mergedReviewHeadIsEquivalent } from './merged-review-head-equivalence'

let root = ''

function git(args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgSign=false', ...args], {
    cwd: root,
    stdio: 'pipe',
    encoding: 'utf8'
  }).trim()
}

async function commit(files: Record<string, string>, message: string): Promise<string> {
  for (const [path, content] of Object.entries(files)) {
    await writeFile(join(root, path), content)
    git(['add', path])
  }
  git(['commit', '-qm', message])
  return git(['rev-parse', 'HEAD'])
}

function isEquivalent(headOid: string, reviewHeadOid: string): Promise<boolean> {
  return mergedReviewHeadIsEquivalent({
    repoPath: root,
    localGitOptions: {},
    reviewHeadOid,
    baseBranchName: 'main',
    headOid
  })
}

/** Local work sits on the older base; the review was rebuilt on a newer main (e.g. via the API). */
async function squashMergedReviewOnNewerBase(
  localFiles: Record<string, string>
): Promise<{ head: string; reviewHead: string }> {
  git(['checkout', '-qb', 'work'])
  const head = await commit(localFiles, 'local change')
  git(['checkout', '-q', 'main'])
  await commit({ 'other.txt': 'two\n' }, 'unrelated main change')
  git(['checkout', '-qb', 'review'])
  const reviewHead = await commit({ 'feature.txt': 'after\n' }, 'review change on newer base')
  git(['checkout', '-q', 'main'])
  const squash = await commit({ 'feature.txt': 'after\n' }, 'squash merge')
  git(['update-ref', 'refs/remotes/origin/main', squash])
  return { head, reviewHead }
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-merged-review-equivalence-')))
  git(['init', '-q', '-b', 'main'])
  git(['config', 'user.name', 'Orca Test'])
  git(['config', 'user.email', 'orca@example.invalid'])
  await commit({ 'feature.txt': 'before\n', 'other.txt': 'one\n' }, 'base')
})

afterEach(async () => {
  vi.restoreAllMocks()
  getLocalGitCapabilityCache().clear()
  await rm(root, { recursive: true, force: true })
})

describe('mergedReviewHeadIsEquivalent', () => {
  it('proves a local commit equal to a review built on a newer base', async () => {
    const { head, reviewHead } = await squashMergedReviewOnNewerBase({
      'feature.txt': 'after\n'
    })

    await expect(isEquivalent(head, reviewHead)).resolves.toBe(true)
  })

  it.each<[string, GitCapability[]]>([
    ['without merge-tree --merge-base', ['merge-tree-merge-base']],
    ['without merge-tree --write-tree', ['merge-tree-write-tree']]
  ])('proves a review built on a newer base %s', async (_label, unsupported) => {
    const { head, reviewHead } = await squashMergedReviewOnNewerBase({
      'feature.txt': 'after\n'
    })
    for (const capability of unsupported) {
      getLocalGitCapabilityCache().rememberUnsupported(capability)
    }

    await expect(isEquivalent(head, reviewHead)).resolves.toBe(true)
  })

  it('still proves a review built on an older base than the local commit', async () => {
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
    const { head, reviewHead } = await squashMergedReviewOnNewerBase({
      'feature.txt': 'after\n',
      'extra.txt': 'unpublished\n'
    })

    await expect(isEquivalent(head, reviewHead)).resolves.toBe(false)
  })

  it('never lazy-fetches a review head missing from a partial clone', async () => {
    const { reviewHead } = await squashMergedReviewOnNewerBase({ 'feature.txt': 'after\n' })
    // The review head stays only on the server, like a commit built through the host's API.
    git(['branch', '-qD', 'review'])
    git(['config', 'uploadpack.allowFilter', 'true'])
    git(['config', 'uploadpack.allowAnySHA1InWant', 'true'])
    const clone = join(root, '.partial-clone')
    git(['clone', '-q', '--filter=blob:none', '--no-local', `file://${root}`, clone])
    const cloneGit = (args: string[]) =>
      execFileSync('git', args, {
        cwd: clone,
        stdio: 'pipe',
        encoding: 'utf8',
        env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }
      }).trim()
    const head = cloneGit(['rev-parse', 'origin/work'])

    await expect(
      mergedReviewHeadIsEquivalent({
        repoPath: clone,
        localGitOptions: {},
        reviewHeadOid: reviewHead,
        baseBranchName: 'main',
        headOid: head
      })
    ).resolves.toBe(false)
    expect(() => cloneGit(['cat-file', '-e', `${reviewHead}^{commit}`])).toThrow()
  })

  it('rejects an earlier merged review on a reused branch name', async () => {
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
