// Real Git: git-annex replaces a linked worktree's `.git` file with a symlink to its admin directory (#59428).
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, open, rm, symlink, truncate, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { NESTED_WORKTREE_REMOVAL_PREFIX } from '../../../shared/worktree/removal/nested-removal'
import { CheckoutIdentityRefusal } from '../../../shared/worktree/removal/removal'
import { removeUnregisteredHostCheckout } from '../../filesystem/host-tree-removal'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { prepareRegisteredLocalWorktreeRemoval } from './registered-local-worktree-preflight'
import {
  captureAcceptedCheckoutGuard,
  readCheckoutMarkerState
} from './worktree-removal-gitdir-identity'

const execFileAsync = promisify(execFile)

let scratchDir = ''
let repoPath = ''

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout.trim()
}

async function addWorktree(name: string): Promise<string> {
  const worktreePath = join(scratchDir, name)
  await git(['worktree', 'add', '-q', worktreePath, '-b', name], repoPath)
  return worktreePath
}

async function writeGitdirMarker(worktreePath: string, name: string): Promise<void> {
  await unlink(join(worktreePath, '.git'))
  await writeFile(join(worktreePath, '.git'), `gitdir: ${join(repoPath, '.git/worktrees', name)}\n`)
}

async function replaceMarkerWithSymlink(worktreePath: string, target: string): Promise<void> {
  await unlink(join(worktreePath, '.git'))
  await symlink(target, join(worktreePath, '.git'))
}

beforeEach(async () => {
  // Deliberately not realpath'd: macOS tmpdir() sits behind the /var -> /private/var symlink.
  scratchDir = await mkdtemp(join(tmpdir(), 'orca-gitdir-identity-'))
  repoPath = join(scratchDir, 'repo')
  await mkdir(repoPath)
  await git(['init', '-q'], repoPath)
  await git(
    ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'seed'],
    repoPath
  )
})

afterEach(async () => {
  await rm(scratchDir, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('checkout marker identity', () => {
  it('accepts a git-annex .git symlink and its conversion back to a gitdir file', async () => {
    const worktreePath = await addWorktree('annexed')
    await replaceMarkerWithSymlink(worktreePath, '../repo/.git/worktrees/annexed')

    const guard = await captureAcceptedCheckoutGuard(worktreePath)
    // An archive hook restores the pointer file so `git worktree remove` accepts the checkout.
    await writeGitdirMarker(worktreePath, 'annexed')

    await expect(guard.verify()).resolves.toBeUndefined()
    await expect(captureAcceptedCheckoutGuard(worktreePath, {}, guard)).resolves.toBeDefined()
  })

  it('refuses removal if the same marker grows beyond Git’s limit after acceptance', async () => {
    const worktreePath = await addWorktree('growing')
    const guard = await captureAcceptedCheckoutGuard(worktreePath)
    await truncate(join(worktreePath, '.git'), 1_048_577)

    await expect(guard.verify()).rejects.toBeInstanceOf(CheckoutIdentityRefusal)
    await expect(
      removeUnregisteredHostCheckout(worktreePath, undefined, guard.markerOptions)
    ).rejects.toBeInstanceOf(CheckoutIdentityRefusal)
  })

  it('refuses a .git symlink to anything but this checkout’s own admin directory', async () => {
    const worktreePath = await addWorktree('annexed')
    await addWorktree('sibling')
    const unrelated = join(scratchDir, 'unrelated')
    await mkdir(unrelated)

    for (const target of [
      join(repoPath, '.git'),
      unrelated,
      join(repoPath, '.git/worktrees/sibling'),
      join(scratchDir, 'missing')
    ]) {
      await replaceMarkerWithSymlink(worktreePath, target)
      expect(await readCheckoutMarkerState(worktreePath)).toEqual({ kind: 'other' })
    }
  })

  it('refuses a marker swapped to another checkout after a symlink was accepted', async () => {
    const worktreePath = await addWorktree('annexed')
    await addWorktree('sibling')
    await replaceMarkerWithSymlink(worktreePath, '../repo/.git/worktrees/annexed')
    const guard = await captureAcceptedCheckoutGuard(worktreePath)

    await writeGitdirMarker(worktreePath, 'sibling')

    await expect(guard.verify()).rejects.toThrow(`A different checkout is now at ${worktreePath}`)
  })

  it('refuses a checkout recreated under the same admin name after a symlink was accepted', async () => {
    const worktreePath = await addWorktree('annexed')
    await replaceMarkerWithSymlink(worktreePath, '../repo/.git/worktrees/annexed')
    const guard = await captureAcceptedCheckoutGuard(worktreePath)

    await writeGitdirMarker(worktreePath, 'annexed')
    // Hold the old admin dir open so the filesystem cannot hand its inode to the recreated one.
    const oldAdminDir = await open(join(repoPath, '.git/worktrees/annexed'), 'r')
    try {
      await git(['worktree', 'remove', '--force', worktreePath], repoPath)
      await git(['worktree', 'add', '-q', worktreePath, '-b', 'recreated'], repoPath)
    } finally {
      await oldAdminDir.close()
    }

    await expect(guard.verify()).rejects.toThrow(`A different checkout is now at ${worktreePath}`)
  })

  it('refuses before teardown until an archive hook restores the gitdir file', async () => {
    const worktreePath = await addWorktree('annexed')
    await replaceMarkerWithSymlink(worktreePath, '../repo/.git/worktrees/annexed')
    const worktrees = await listWorktreesStrict(repoPath)
    const registeredWorktree = worktrees.find((worktree) => worktree.branch.endsWith('/annexed'))
    if (!registeredWorktree) {
      throw new Error('annexed worktree is not registered')
    }
    const repo: Repo = { id: 'r', path: repoPath, displayName: 'r', badgeColor: '', addedAt: 0 }
    const checkoutGuard = await captureAcceptedCheckoutGuard(worktreePath)
    const prepare = () =>
      prepareRegisteredLocalWorktreeRemoval({
        repo,
        registeredWorktree,
        force: true,
        localOptions: {},
        hasLocalOptions: false,
        checkoutGuard,
        linkedPaths: [],
        prelistedWorktrees: worktrees
      })

    await expect(prepare()).rejects.toThrow(`while its .git is a symlink`)
    await writeGitdirMarker(worktreePath, 'annexed')
    expect((await prepare())?.guard.gitdir).not.toContain('#symlink:')
  })

  async function prepareOuterRemoval() {
    const worktreePath = await addWorktree('outer')
    const worktrees = await listWorktreesStrict(repoPath)
    const registeredWorktree = worktrees.find((worktree) => worktree.branch.endsWith('/outer'))
    if (!registeredWorktree) {
      throw new Error('outer worktree is not registered')
    }
    const repo: Repo = { id: 'r', path: repoPath, displayName: 'r', badgeColor: '', addedAt: 0 }
    const prepared = await prepareRegisteredLocalWorktreeRemoval({
      repo,
      registeredWorktree,
      force: true,
      localOptions: {},
      hasLocalOptions: false,
      linkedPaths: [],
      prelistedWorktrees: worktrees
    })
    if (!prepared) {
      throw new Error('expected a prepared removal')
    }
    return { worktreePath, prepared }
  }

  it('refuses to orphan a commit made on a newly detached HEAD after preflight', async () => {
    const { worktreePath, prepared } = await prepareOuterRemoval()
    await git(['checkout', '-q', '--detach'], worktreePath)
    await writeFile(join(worktreePath, 'work.txt'), 'last edit\n')
    await git(['add', 'work.txt'], worktreePath)
    await git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'work'], worktreePath)

    await expect(prepared.verifyBeforeDelete()).rejects.toThrow(CheckoutIdentityRefusal)
    await unlink(join(worktreePath, '.git'))
    await expect(prepared.verifyBeforeDelete()).rejects.toThrow(CheckoutIdentityRefusal)
  })

  it('refuses a worktree that gains a nested checkout before deletion', async () => {
    const { worktreePath, prepared } = await prepareOuterRemoval()
    await git(['worktree', 'add', '-q', join(worktreePath, 'inner'), '-b', 'inner'], repoPath)

    await expect(prepared.verifyBeforeDelete()).rejects.toThrow(CheckoutIdentityRefusal)
    await expect(prepared.verifyBeforeDelete()).rejects.toThrow(NESTED_WORKTREE_REMOVAL_PREFIX)
  })
})
