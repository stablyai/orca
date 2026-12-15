import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { listWorktreesStrict } from '../catalog/worktree-listing'
import { areWorktreePathsEqual } from '../catalog/worktree-path-comparison'
import { assertWorktreeDirectoriesRemovable } from './worktree-removal-permissions'
import { removeWorktree } from './worktree-removal'

const execFileAsync = promisify(execFile)
const canObservePosixPermissions = process.platform !== 'win32' && process.getuid?.() !== 0

let scratchDir = ''
let repoPath = ''
let worktreePath = ''

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout
}

async function isRegistered(path: string): Promise<boolean> {
  return (await listWorktreesStrict(repoPath)).some((worktree) =>
    areWorktreePathsEqual(worktree.path, path)
  )
}

async function removalError(): Promise<Error | null> {
  return removeWorktree(repoPath, worktreePath, true, { deleteBranch: false }).then(
    () => null,
    (error: unknown) => (error instanceof Error ? error : new Error(String(error)))
  )
}

beforeEach(async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-worktree-permissions-')))
  repoPath = join(scratchDir, 'repo')
  worktreePath = join(scratchDir, 'feature')
  await mkdir(repoPath, { recursive: true })
  await git(['init', '-q'], repoPath)
  await git(['config', 'user.email', 'removal@example.invalid'], repoPath)
  await git(['config', 'user.name', 'Worktree Removal'], repoPath)
  await git(['config', 'core.autocrlf', 'false'], repoPath)
  await git(['config', 'maintenance.auto', 'false'], repoPath)
  await git(['config', 'gc.auto', '0'], repoPath)
  await writeFile(join(repoPath, 'seed.txt'), 'seed\n')
  await git(['add', '-A'], repoPath)
  await git(['commit', '-qm', 'seed'], repoPath)
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
})

afterEach(async () => {
  await removeTree(scratchDir)
})

describe('local POSIX worktree removal permission preflight', () => {
  it('defers a missing worktree path to Git', async () => {
    await expect(
      assertWorktreeDirectoriesRemovable(join(scratchDir, 'missing'))
    ).resolves.toBeUndefined()
  })

  it.runIf(canObservePosixPermissions)(
    'keeps the checkout and registration when a non-empty directory cannot lose its entries',
    async () => {
      const blockedDir = join(worktreePath, 'nested', 'blocked')
      await mkdir(blockedDir, { recursive: true })
      await writeFile(join(blockedDir, 'file.txt'), 'keep\n')
      await chmod(blockedDir, 0o555)
      try {
        const error = await removalError()
        expect(error).toBeInstanceOf(Error)
        expect(error?.message).toContain(blockedDir)
        expect(error?.message).toContain('not writable by the current user')
        expect(await readFile(join(worktreePath, 'seed.txt'), 'utf8')).toBe('seed\n')
        expect(await readFile(join(blockedDir, 'file.txt'), 'utf8')).toBe('keep\n')
        expect(await isRegistered(worktreePath)).toBe(true)
        await chmod(blockedDir, 0o755)
      } finally {
        await chmod(blockedDir, 0o755).catch(() => {})
      }

      await removeWorktree(repoPath, worktreePath, true, { deleteBranch: false })
      expect(existsSync(worktreePath)).toBe(false)
      expect(await isRegistered(worktreePath)).toBe(false)
    }
  )

  it.runIf(canObservePosixPermissions)(
    'does not treat a read-only file in a writable directory as a blocker',
    async () => {
      const readOnlyFile = join(worktreePath, 'read-only.txt')
      await writeFile(readOnlyFile, 'data\n')
      await chmod(readOnlyFile, 0o444)
      try {
        await removeWorktree(repoPath, worktreePath, true, { deleteBranch: false })
        expect(existsSync(worktreePath)).toBe(false)
        expect(await isRegistered(worktreePath)).toBe(false)
      } finally {
        await chmod(readOnlyFile, 0o644).catch(() => {})
      }
    }
  )

  it.runIf(canObservePosixPermissions)(
    'does not follow a symlinked directory out of the worktree',
    async () => {
      const outside = join(scratchDir, 'outside')
      const blockedDir = join(outside, 'blocked')
      await mkdir(blockedDir, { recursive: true })
      await writeFile(join(blockedDir, 'file.txt'), 'outside\n')
      await chmod(blockedDir, 0o555)
      await symlink(outside, join(worktreePath, 'linked'))
      try {
        await removeWorktree(repoPath, worktreePath, true, { deleteBranch: false })
        expect(await readFile(join(blockedDir, 'file.txt'), 'utf8')).toBe('outside\n')
      } finally {
        await chmod(blockedDir, 0o755).catch(() => {})
      }
    }
  )
})
