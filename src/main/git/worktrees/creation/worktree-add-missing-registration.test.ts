import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { GitCommandTimeoutError } from '../../../../shared/git/commands/git-command-timeout'
import type * as GitExecFile from '../../command-runner/git-exec-file'
import { listWorktreesStrict } from '../catalog/worktree-listing'
import { areWorktreePathsEqual } from '../catalog/worktree-path-comparison'
import { addWorktree } from './worktree-add'
import { addSparseWorktree } from './worktree-sparse-add'

const addFailure = vi.hoisted((): { replace: ((error: unknown) => unknown) | null } => ({
  replace: null
}))

// Pass-through: after the real `worktree add` fails, a case can reshape its error.
vi.mock('../../command-runner/git-exec-file', async (importOriginal) => {
  const actual = await importOriginal<typeof GitExecFile>()
  return {
    ...actual,
    gitExecFileAsync: async (...args: Parameters<typeof actual.gitExecFileAsync>) => {
      const isAdd = args[0].includes('worktree') && args[0].includes('add')
      try {
        return await actual.gitExecFileAsync(...args)
      } catch (error) {
        throw isAdd ? (addFailure.replace?.(error) ?? error) : error
      }
    }
  }
})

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

describe('addWorktree when git fails after creating the checkout', () => {
  // What Orca's create flows pass after picking and claiming a path that does not exist.
  const provenAbsent = { pathProvenAbsent: true }

  async function writeFailingHook(extraCommands = ''): Promise<void> {
    const hookPath = join(repoPath, '.git', 'hooks', 'post-checkout')
    await mkdir(join(repoPath, '.git', 'hooks'), { recursive: true })
    await writeFile(hookPath, `#!/bin/sh\n${extraCommands}echo "hook failed" >&2\nexit 1\n`)
    await chmod(hookPath, 0o755)
  }

  beforeEach(() => {
    vi.stubEnv('GIT_CONFIG_GLOBAL', process.platform === 'win32' ? 'NUL' : '/dev/null')
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    addFailure.replace = null
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    addFailure.replace = null
  })

  it('removes the new checkout, its registration and its branch', async () => {
    await writeFailingHook()
    const targetPath = join(workspaceRoot, 'hook-fails')

    await expect(
      addWorktree(repoPath, targetPath, 'hook-fails', 'HEAD', false, false, provenAbsent)
    ).rejects.toThrow(/hook failed/)

    expect(existsSync(targetPath)).toBe(false)
    expect(await isRegistered(targetPath)).toBe(false)
    expect(await listBranches()).toEqual(['main'])
  })

  it('removes the checkout when the retry after clearing a stale registration fails the hook', async () => {
    const targetPath = join(workspaceRoot, 'reused-slot')
    await git(['worktree', 'add', '-q', '-b', 'old-target', targetPath, 'HEAD'])
    await removeTree(targetPath)
    await writeFailingHook()

    await expect(
      addWorktree(repoPath, targetPath, 'fresh-branch', 'HEAD', false, false, provenAbsent)
    ).rejects.toThrow(/hook failed/)

    expect(existsSync(targetPath)).toBe(false)
    expect(await isRegistered(targetPath)).toBe(false)
    expect(await listBranches()).toEqual(['main', 'old-target'])
  })

  // HEAD has no pinned OID, so its reflog guards the branch; `main` pins the start OID for update-ref.
  it.each(['HEAD', 'main'])(
    'removes the checkout but keeps a branch that gained its own commit (base %s)',
    async (baseBranch) => {
      await writeFailingHook('git commit -q --allow-empty -m "hook commit"\n')
      const targetPath = join(workspaceRoot, 'moved-branch')
      const baseOid = await git(['rev-parse', 'HEAD'])

      await expect(
        addWorktree(repoPath, targetPath, 'moved-branch', baseBranch, false, false, provenAbsent)
      ).rejects.toThrow(/hook failed/)

      expect(existsSync(targetPath)).toBe(false)
      expect(await isRegistered(targetPath)).toBe(false)
      expect(await git(['rev-parse', 'moved-branch~1'])).toBe(baseOid)
    }
  )

  it('keeps an existing checkout on the branch when -b refuses that branch', async () => {
    const targetPath = join(workspaceRoot, 'live')
    await git(['worktree', 'add', '-q', '-b', 'live', targetPath, 'HEAD'])

    await expect(
      addWorktree(repoPath, targetPath, 'live', 'HEAD', false, false, provenAbsent)
    ).rejects.toThrow(/already exists/)

    expect(existsSync(join(targetPath, 'src', 'index.ts'))).toBe(true)
    expect(await isRegistered(targetPath)).toBe(true)
    expect(await listBranches()).toEqual(['live', 'main'])
  })

  it('keeps a stale registration and its existing branch when -b refuses that branch', async () => {
    const targetPath = join(workspaceRoot, 'stale-same')
    await git(['worktree', 'add', '-q', '-b', 'stale-same', targetPath, 'HEAD'])
    await removeTree(targetPath)
    const tip = await git(['rev-parse', 'refs/heads/stale-same'])

    await expect(
      addWorktree(repoPath, targetPath, 'stale-same', 'HEAD', false, false, provenAbsent)
    ).rejects.toThrow(/already exists/)

    expect(await isRegistered(targetPath)).toBe(true)
    expect(await git(['rev-parse', 'refs/heads/stale-same'])).toBe(tip)
  })

  it('deletes the new branch when a failing smudge filter makes Git remove the checkout', async () => {
    await writeFile(join(repoPath, '.gitattributes'), 'src/index.ts filter=broken\n')
    await git(['add', '.gitattributes'])
    await git(['commit', '-qm', 'filter'])
    await git(['config', 'filter.broken.smudge', 'false'])
    await git(['config', 'filter.broken.required', 'true'])
    const targetPath = join(workspaceRoot, 'smudge-fails')

    await expect(
      addWorktree(repoPath, targetPath, 'smudge-fails', 'HEAD', false, false, provenAbsent)
    ).rejects.toThrow(/smudge filter broken failed/)

    expect(existsSync(targetPath)).toBe(false)
    expect(await isRegistered(targetPath)).toBe(false)
    expect(await listBranches()).toEqual(['main'])
  })

  it.each([
    ['a timeout', () => new GitCommandTimeoutError(180_000), false],
    ['an abort', () => new Error('The operation was aborted'), true]
  ])('leaves the checkout alone after %s', async (_label, makeFailure, aborts) => {
    await writeFailingHook()
    const controller = new AbortController()
    const failure = makeFailure()
    // The real add has run and left its checkout; only the reported outcome changes.
    addFailure.replace = () => {
      if (aborts) {
        controller.abort()
      }
      return failure
    }
    const targetPath = join(workspaceRoot, 'interrupted')

    await expect(
      addWorktree(repoPath, targetPath, 'interrupted', 'HEAD', false, false, {
        ...provenAbsent,
        signal: controller.signal
      })
    ).rejects.toBe(failure)

    expect(existsSync(targetPath)).toBe(true)
    expect(await isRegistered(targetPath)).toBe(true)
    expect(await listBranches()).toEqual(['interrupted', 'main'])
  })

  it('leaves a directory that existed before the call alone', async () => {
    await writeFailingHook()
    const targetPath = join(workspaceRoot, 'pre-existing')
    await mkdir(targetPath)

    await expect(addWorktree(repoPath, targetPath, 'pre-existing', 'HEAD')).rejects.toThrow(
      /hook failed/
    )

    expect(existsSync(targetPath)).toBe(true)
    expect(await isRegistered(targetPath)).toBe(true)
    expect(await listBranches()).toEqual(['main', 'pre-existing'])
  })
})

// A create's caller is approved again after each wait, the base's resolution included: Git asks
// before each of its commands starts, so a refusal before the add's own leaves nothing behind.
describe('addWorktree asked whether a command may still start', () => {
  it('leaves no worktree and no branch for a refusal before the add starts', async () => {
    // One unrefused add tells at which of its asks the checkout is not written yet.
    const unrefusedPath = join(workspaceRoot, 'unrefused')
    const writtenAtAsk: boolean[] = []
    await addWorktree(repoPath, unrefusedPath, 'unrefused', 'HEAD', false, false, {
      canStart: () => {
        writtenAtAsk.push(existsSync(unrefusedPath))
        return true
      }
    })

    for (let allowed = 0; allowed <= writtenAtAsk.lastIndexOf(false); allowed += 1) {
      const branch = `refused-${allowed}`
      const refusedPath = join(workspaceRoot, branch)
      let granted = allowed
      let refused = false
      await expect(
        addWorktree(repoPath, refusedPath, branch, 'HEAD', false, false, {
          canStart: () => {
            if (granted > 0) {
              granted -= 1
              return true
            }
            refused = true
            return false
          }
        })
      ).rejects.toThrow()
      expect(refused).toBe(true)
      expect(existsSync(refusedPath)).toBe(false)
      expect(await isRegistered(refusedPath)).toBe(false)
    }
    expect(await listBranches()).toEqual(['main', 'unrefused'])
  })
})
