import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { listWorktreesStrict } from '../catalog/worktree-listing'
import { areWorktreePathsEqual } from '../catalog/worktree-path-comparison'
import { addWorktree } from './worktree-add'
import { addSparseWorktree } from './worktree-sparse-add'

const execFileAsync = promisify(execFile)

let scratchDir = ''
let repoPath = ''
let workspaceRoot = ''

async function git(args: string[], cwd = repoPath): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout.trim()
}

async function isRegistered(worktreePath: string): Promise<boolean> {
  return (await listWorktreesStrict(repoPath)).some((row) =>
    areWorktreePathsEqual(row.path, worktreePath)
  )
}

async function listBranches(): Promise<string[]> {
  const out = await git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/'])
  return out ? out.split(/\r?\n/).sort() : []
}

async function readAdminPath(worktreePath: string): Promise<string> {
  const rawGitdir = (await readFile(join(worktreePath, '.git'), 'utf8'))
    .trim()
    .replace(/^gitdir: /, '')
  return resolve(worktreePath, rawGitdir)
}

beforeEach(async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-add-missing-reg-')))
  repoPath = join(scratchDir, 'repo')
  workspaceRoot = join(scratchDir, 'workspaces')
  await mkdir(repoPath, { recursive: true })
  await mkdir(workspaceRoot, { recursive: true })
  await git(['init', '-q'], repoPath)
  await git(['symbolic-ref', 'HEAD', 'refs/heads/main'], repoPath)
  await git(['config', 'user.email', 'test@example.invalid'], repoPath)
  await git(['config', 'user.name', 'Test User'], repoPath)
  await git(['config', 'maintenance.auto', 'false'], repoPath)
  await git(['config', 'gc.auto', '0'], repoPath)
  await mkdir(join(repoPath, 'src'), { recursive: true })
  await writeFile(join(repoPath, 'src', 'index.ts'), 'export const ok = true\n')
  await git(['add', '-A'], repoPath)
  await git(['commit', '-qm', 'seed'], repoPath)
})

afterEach(async () => {
  await removeTree(scratchDir)
})

describe('addWorktree recovery for stale missing registrations', () => {
  it('clears a missing unlocked registration without pruning sibling missing registrations', async () => {
    const targetPath = join(workspaceRoot, 'reused-slot')
    const siblingPath = join(workspaceRoot, 'other-missing')
    await git(['worktree', 'add', '-q', '-b', 'old-target', targetPath, 'HEAD'])
    await git(['worktree', 'add', '-q', '-b', 'old-sibling', siblingPath, 'HEAD'])
    await removeTree(targetPath)
    await removeTree(siblingPath)

    await addWorktree(repoPath, targetPath, 'fresh-branch', 'HEAD')

    expect(existsSync(join(targetPath, 'src', 'index.ts'))).toBe(true)
    expect(await git(['symbolic-ref', '--short', 'HEAD'], targetPath)).toBe('fresh-branch')
    expect(await isRegistered(targetPath)).toBe(true)
    expect(await isRegistered(siblingPath)).toBe(true)
    expect(await listBranches()).toEqual(['fresh-branch', 'main', 'old-sibling', 'old-target'])
  })

  it('recovers for addSparseWorktree and checkoutExistingBranch on the same missing path', async () => {
    const sparsePath = join(workspaceRoot, 'sparse-slot')
    await git(['worktree', 'add', '-q', '-b', 'stale-sparse', sparsePath, 'HEAD'])
    await removeTree(sparsePath)

    await addSparseWorktree(repoPath, sparsePath, 'fresh-sparse', ['src'], 'HEAD')
    expect(existsSync(join(sparsePath, 'src', 'index.ts'))).toBe(true)
    expect(await git(['symbolic-ref', '--short', 'HEAD'], sparsePath)).toBe('fresh-sparse')

    const existingPath = join(workspaceRoot, 'existing-slot')
    await git(['worktree', 'add', '-q', '-b', 'reuse-me', existingPath, 'HEAD'])
    await removeTree(existingPath)

    await addWorktree(repoPath, existingPath, 'reuse-me', undefined, false, false, {
      checkoutExistingBranch: true
    })
    expect(await git(['symbolic-ref', '--short', 'HEAD'], existingPath)).toBe('reuse-me')

    const headDefaultPath = join(workspaceRoot, 'head-default-slot')
    await git(['worktree', 'add', '-q', '-b', 'stale-head', headDefaultPath, 'HEAD'])
    await removeTree(headDefaultPath)

    await addWorktree(repoPath, headDefaultPath, 'fresh-head')
    expect(await git(['symbolic-ref', '--short', 'HEAD'], headDefaultPath)).toBe('fresh-head')
  })

  it.skipIf(process.platform === 'win32')(
    'recovers when the workspace root is reached through a symlinked parent',
    async () => {
      const linkRoot = join(scratchDir, 'workspaces-link')
      await symlink(workspaceRoot, linkRoot)
      const linkedTarget = join(linkRoot, 'via-symlink')
      await git(['worktree', 'add', '-q', '-b', 'old-linked', linkedTarget, 'HEAD'])
      await removeTree(linkedTarget)

      await addWorktree(repoPath, linkedTarget, 'new-linked', 'HEAD')
      expect(await git(['symbolic-ref', '--short', 'HEAD'], linkedTarget)).toBe('new-linked')
    }
  )

  it('preserves an existing branch with unique commits when -b fails against a missing registration', async () => {
    await git(['checkout', '-q', '-b', 'existing-work'])
    await writeFile(join(repoPath, 'src', 'unique.ts'), 'export const unique = 1\n')
    await git(['add', 'src/unique.ts'])
    await git(['commit', '-qm', 'unique work'])
    const uniqueTip = await git(['rev-parse', 'HEAD'])
    await git(['checkout', '-q', 'main'])

    const missingPath = join(workspaceRoot, 'missing-slot')
    await git(['worktree', 'add', '-q', '-b', 'old-slot', missingPath, 'HEAD'])
    const adminPath = await readAdminPath(missingPath)
    await removeTree(missingPath)

    await expect(addWorktree(repoPath, missingPath, 'existing-work', 'HEAD')).rejects.toThrow(
      /already exists/
    )
    expect(await git(['rev-parse', 'refs/heads/existing-work'])).toBe(uniqueTip)
    expect(existsSync(adminPath)).toBe(true)
    expect(await isRegistered(missingPath)).toBe(true)
  })

  it('refuses a locked missing registration and removes the stray branch created by -b', async () => {
    const lockedPath = join(workspaceRoot, 'locked-slot')
    await git(['worktree', 'add', '-q', '-b', 'locked-old', lockedPath, 'HEAD'])
    const adminPath = await readAdminPath(lockedPath)
    await git(['worktree', 'lock', '--reason', 'on external drive', lockedPath])
    await removeTree(lockedPath)

    await expect(addWorktree(repoPath, lockedPath, 'should-not-leak', 'HEAD')).rejects.toThrow(
      /missing but locked worktree/
    )
    expect(existsSync(adminPath)).toBe(true)
    expect(await isRegistered(lockedPath)).toBe(true)
    expect(await listBranches()).toEqual(['locked-old', 'main'])
  })

  it('refuses a missing registration with a submodule store and removes the stray -b branch', async () => {
    const subPath = join(workspaceRoot, 'sub-slot')
    await git(['worktree', 'add', '-q', '-b', 'sub-old', subPath, 'HEAD'])
    const adminPath = await readAdminPath(subPath)
    await mkdir(join(adminPath, 'modules', 'vendor'), { recursive: true })
    await writeFile(join(adminPath, 'modules', 'vendor', 'HEAD'), 'ref: refs/heads/main\n')
    await removeTree(subPath)

    await expect(addWorktree(repoPath, subPath, 'sub-leak', 'HEAD')).rejects.toThrow(
      /working trees containing submodules cannot be moved or removed/
    )
    expect(existsSync(join(adminPath, 'modules', 'vendor', 'HEAD'))).toBe(true)
    expect(await isRegistered(subPath)).toBe(true)
    expect(await listBranches()).toEqual(['main', 'sub-old'])
  })

  it('refuses when an existing directory occupies the stale path and removes the stray -b branch', async () => {
    const dirPath = join(workspaceRoot, 'empty-dir-slot')
    await git(['worktree', 'add', '-q', '-b', 'dir-old', dirPath, 'HEAD'])
    const adminPath = await readAdminPath(dirPath)
    await removeTree(dirPath)
    await mkdir(dirPath, { recursive: true })

    await expect(addWorktree(repoPath, dirPath, 'dir-leak', 'HEAD')).rejects.toThrow(
      /missing but already registered worktree/
    )
    expect(existsSync(dirPath)).toBe(true)
    expect(existsSync(adminPath)).toBe(true)
    expect(await isRegistered(dirPath)).toBe(true)
    expect(await listBranches()).toEqual(['dir-old', 'main'])
  })
})
