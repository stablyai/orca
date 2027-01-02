import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { createWorktreePreparationLockReason } from '#shared/worktree/creation/create-preparation'
import { listWorktreesStrict } from '../catalog/worktree-listing'
import { areWorktreePathsEqual } from '../catalog/worktree-path-comparison'
import { addWorktree } from './worktree-add'
import {
  finalizePreparedWorktree,
  prepareWorktreeCreateCheckout
} from './worktree-create-preparation'
import { WorktreePreparationOperation } from './worktree-preparation-operation'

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

describe('a create whose Git hook fails after the checkout', () => {
  // What Orca's create flows pass after picking and claiming a path that does not exist.
  const provenAbsent = { pathProvenAbsent: true }
  const hookWork =
    'echo mine >> src/index.ts\necho mine > notes.txt\necho mine > secret.env\ngit commit -q --allow-empty -m "hook commit"\n'

  async function writeHook(body: string): Promise<void> {
    const hookPath = join(repoPath, '.git', 'hooks', 'post-checkout')
    await mkdir(join(repoPath, '.git', 'hooks'), { recursive: true })
    await writeFile(hookPath, `#!/bin/sh\n${body}\n`)
    await chmod(hookPath, 0o755)
  }

  async function expectHookWorkKept(targetPath: string, branch: string): Promise<void> {
    expect(await readFile(join(targetPath, 'src', 'index.ts'), 'utf8')).toMatch(/mine\n$/)
    expect(await readFile(join(targetPath, 'notes.txt'), 'utf8')).toBe('mine\n')
    expect(await readFile(join(targetPath, 'secret.env'), 'utf8')).toBe('mine\n')
    expect(await git(['log', '-1', '--format=%s', branch])).toBe('hook commit')
  }

  beforeEach(async () => {
    vi.stubEnv('GIT_CONFIG_GLOBAL', process.platform === 'win32' ? 'NUL' : '/dev/null')
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    await writeFile(join(repoPath, '.git', 'info', 'exclude'), 'secret.env\n')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  // 255 and 128 are also what Git exits with when it refuses a new or an existing branch.
  it.each([
    ['new', 1],
    ['new', 255],
    ['existing', 1],
    ['existing', 128]
  ])('keeps every file and returns the error for a %s branch (exit %i)', async (kind, exitCode) => {
    await writeHook(
      `${hookWork}printf '\\033[31mhook\\033[0m failed\\007\\n' >&2\nexit ${exitCode}`
    )
    const reuse = kind === 'existing'
    if (reuse) {
      await git(['branch', 'work'])
    }
    const targetPath = join(workspaceRoot, 'work')
    const add = () =>
      addWorktree(repoPath, targetPath, 'work', reuse ? undefined : 'main', false, false, {
        ...provenAbsent,
        checkoutExistingBranch: reuse
      })

    expect((await add()).checkoutHookWarning).toMatch(/hook failed\. hook failed$/)
    await expectHookWorkKept(targetPath, 'work')
    expect(await isRegistered(targetPath)).toBe(true)

    // A second create that lost the race for the same path and branch.
    await expect(add()).rejects.toThrow(/already exists/)
    await expectHookWorkKept(targetPath, 'work')
  })

  // A held lock file on Windows refuses the delete like the folder without write access does here.
  it.skipIf(process.platform === 'win32').each([
    ['stays shut', 'chmod 555 "$gitdir"', false],
    [
      'opens again',
      'chmod 555 "$gitdir"; (sleep 0.6; chmod 755 "$gitdir") >/dev/null 2>&1 &',
      true
    ],
    ['was unlocked by the hook', 'git worktree unlock "$PWD"', true]
  ])(
    'keeps a prepared checkout whose Git folder %s after the hook',
    async (_case, lockWork, opens) => {
      const targetPath = join(workspaceRoot, 'work')
      await writeHook(`${hookWork}gitdir=$(git rev-parse --absolute-git-dir)\n${lockWork}`)
      const preparedPath = join(workspaceRoot, 'prepared')
      const lockReason = createWorktreePreparationLockReason('test')
      const operation = new WorktreePreparationOperation({})
      await prepareWorktreeCreateCheckout({
        repoPath,
        worktreePath: preparedPath,
        baseBranch: 'main',
        lockReason,
        operation
      })

      const opened = await finalizePreparedWorktree({
        repoPath,
        preparedPath,
        worktreePath: targetPath,
        branch: 'work',
        baseBranch: 'main',
        expectedLockReason: lockReason,
        operation
      }).then(
        () => true,
        () => false
      )

      expect(opened).toBe(opens)
      expect(await isRegistered(targetPath)).toBe(opens)
      await chmod(await readAdminPath(targetPath), 0o755)
      await expectHookWorkKept(targetPath, 'work')
    }
  )
})
