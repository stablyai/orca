// Real Git verifies what `worktree add` does with registrations whose folder is gone.
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { listWorktreesStrict } from '../catalog/worktree-listing'
import { areWorktreePathsEqual } from '../catalog/worktree-path-comparison'
import { addWorktree } from './worktree-add'

let root = ''
let repoPath = ''

async function git(cwd: string, ...argv: string[]): Promise<string> {
  return (await gitExecFileAsync(argv, { cwd })).stdout.trim()
}

async function isRegistered(path: string): Promise<boolean> {
  return (await listWorktreesStrict(repoPath)).some((worktree) =>
    areWorktreePathsEqual(worktree.path, path)
  )
}

async function branchExists(branch: string): Promise<boolean> {
  return (await git(repoPath, 'branch', '--list', branch)) !== ''
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-worktree-add-')))
  repoPath = join(root, 'repo')
  await git(root, 'init', '--quiet', 'repo')
  await git(repoPath, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  await git(repoPath, 'config', 'user.name', 'Worktree Add Test')
  await git(repoPath, 'config', 'user.email', 'test@example.com')
  await git(repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'base')
})

afterEach(async () => {
  vi.restoreAllMocks()
  await removeTempDirs([root])
})

describe('addWorktree over a registration whose folder is gone', () => {
  it.each([
    { name: 'a new branch', existingBranch: false },
    { name: 'an existing branch', existingBranch: true }
  ])('adds $name at the path and unregisters only that path', async ({ existingBranch }) => {
    const ghostPath = join(root, 'ghost')
    const otherPath = join(root, 'other')
    await git(repoPath, 'worktree', 'add', '--quiet', '-b', 'ghost/one', ghostPath)
    await git(repoPath, 'worktree', 'add', '--quiet', '-b', 'other/one', otherPath)
    if (existingBranch) {
      await git(repoPath, 'branch', 'ghost/two')
    }
    await rm(ghostPath, { recursive: true })
    await rm(otherPath, { recursive: true })

    await addWorktree(
      repoPath,
      ghostPath,
      'ghost/two',
      existingBranch ? undefined : 'main',
      false,
      false,
      {
        checkoutExistingBranch: existingBranch
      }
    )

    expect(await git(ghostPath, 'branch', '--show-current')).toBe('ghost/two')
    expect(await branchExists('ghost/one')).toBe(true)
    // A repo-wide prune would also have dropped the other deleted checkout.
    expect(await isRegistered(otherPath)).toBe(true)
  })

  it('keeps a locked registration and Git refusal', async () => {
    const ghostPath = join(root, 'ghost')
    await git(repoPath, 'worktree', 'add', '--quiet', '--lock', '-b', 'ghost/one', ghostPath)
    await rm(ghostPath, { recursive: true })
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    await expect(
      addWorktree(repoPath, ghostPath, 'ghost/two', 'main', false, false)
    ).rejects.toThrow(/locked/)

    expect(await isRegistered(ghostPath)).toBe(true)
  })

  it('keeps Git refusal when the folder still exists', async () => {
    const livePath = join(root, 'live')
    await git(repoPath, 'worktree', 'add', '--quiet', '-b', 'live/one', livePath)

    await expect(addWorktree(repoPath, livePath, 'live/two', 'main', false, false)).rejects.toThrow(
      /already exists|already registered|already checked out/
    )

    expect(await isRegistered(livePath)).toBe(true)
    expect(await git(livePath, 'branch', '--show-current')).toBe('live/one')
  })
})
