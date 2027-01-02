// Real Git verifies deletion/refusal behavior.
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { listWorktreesStrict } from '../catalog/worktree-listing'
import { forceDeleteLocalBranch } from './worktree-branch-removal'
import {
  deleteBranchOfUnregisteredWorktree,
  removeMissingWorktreeRegistration,
  removePrunableWorktreeRegistration,
  removeWorktree
} from './worktree-removal'
import { tryRecoverMissingGitLinkRemovalError } from './prunable-worktree-registration-removal'
import {
  _queuedWorktreeDeletesForTests,
  runUnderWorktreeDeleteLimit,
  WORKTREE_DELETE_CONCURRENCY
} from './worktree-delete-limit'
import { areWorktreePathsEqual } from '../catalog/worktree-path-comparison'
import { isPrunableGitFileWorktree } from '../../../workspaces/removal/worktree-prunable-git-file'
import { removeStaleLocalWorktreeRegistration } from '../../../workspaces/removal/local-worktree-removal-recovery'
import { prepareRegisteredLocalWorktreeRemoval } from '../../../workspaces/removal/registered-local-worktree-preflight'
import * as transparentFs from '../../../filesystem/asar-transparent-fs'
import * as worktreeRemovalSafety from '../../../workspaces/removal/worktree-removal-safety'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import '../../../workspaces/removal/worktree-trash'

vi.mock('../../../workspaces/removal/worktree-removal-safety', { spy: true })
vi.mock('../../../filesystem/asar-transparent-fs', { spy: true })

const execFileAsync = promisify(execFile)

installRealWorkerThreadChildProcesses()

let scratchDir = ''
let repoPath = ''
let workspaceRoot = ''
let worktreePath = ''

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout
}

// Git prints forward slashes on Windows, so compare parsed paths.
async function isRegistered(path: string): Promise<boolean> {
  return (await listWorktreesStrict(repoPath)).some((worktree) =>
    areWorktreePathsEqual(worktree.path, path)
  )
}

beforeEach(async () => {
  // Canonicalize macOS /var temp paths to match Git's /private/var output.
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-worktree-removal-')))
  repoPath = join(scratchDir, 'repo')
  workspaceRoot = join(scratchDir, 'workspaces')
  worktreePath = join(workspaceRoot, 'repo', 'feature')
  await mkdir(repoPath, { recursive: true })
  await mkdir(join(workspaceRoot, 'repo'), { recursive: true })
  await git(['init', '-q'], repoPath)
  await git(['config', 'user.email', 'removal@example.invalid'], repoPath)
  await git(['config', 'user.name', 'Worktree Removal'], repoPath)
  await git(['config', 'core.autocrlf', 'false'], repoPath)
  // Disable detached maintenance that could race fixture teardown.
  await git(['config', 'maintenance.auto', 'false'], repoPath)
  await git(['config', 'gc.auto', '0'], repoPath)
  await writeFile(join(repoPath, 'seed.txt'), 'seed\n')
  // Committed before the worktree exists so its branch stays merged and branch cleanup can run.
  await mkdir(join(repoPath, 'node_modules', 'pkg'), { recursive: true })
  await writeFile(join(repoPath, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1\n')
  await git(['add', '-A'], repoPath)
  await git(['commit', '-qm', 'seed'], repoPath)
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
})

afterEach(async () => {
  await removeTree(scratchDir)
})

describe('worktree removal against the real Git binary', () => {
  it.runIf(process.platform === 'win32')(
    'keeps a checkout recreated after the Windows removal absence check',
    async () => {
      const marker = await readFile(join(worktreePath, '.git'), 'utf8')
      const replacementFile = join(worktreePath, 'local.txt')
      const missingSpy = vi
        .spyOn(worktreeRemovalSafety, 'isWorktreePathMissing')
        .mockImplementationOnce(async () => {
          expect(existsSync(worktreePath)).toBe(false)
          await mkdir(worktreePath)
          await writeFile(join(worktreePath, '.git'), marker)
          await writeFile(replacementFile, 'uncommitted replacement work\n')
          return true
        })
      try {
        await expect(removeWorktree(repoPath, worktreePath, true)).rejects.toThrow(
          /Worktree path appeared during deletion/
        )
      } finally {
        missingSpy.mockRestore()
      }
      expect(await readFile(replacementFile, 'utf8')).toBe('uncommitted replacement work\n')
      expect(await isRegistered(worktreePath)).toBe(true)
    }
  )

  it.runIf(process.platform === 'win32')(
    'refuses a registration locked after the Windows checkout is removed',
    async () => {
      const missingSpy = vi
        .spyOn(worktreeRemovalSafety, 'isWorktreePathMissing')
        .mockImplementationOnce(async () => {
          expect(existsSync(worktreePath)).toBe(false)
          await git(['worktree', 'lock', '--reason', 'late lock', worktreePath], repoPath)
          return true
        })
      try {
        await expect(removeWorktree(repoPath, worktreePath, true)).rejects.toThrow(
          /cannot remove a locked working tree.*late lock/
        )
      } finally {
        missingSpy.mockRestore()
      }
      expect(await isRegistered(worktreePath)).toBe(true)
    }
  )

  it.runIf(process.platform === 'win32')(
    'keeps the checkout intact while another process has it as its working directory',
    async () => {
      const holder = spawn('cmd.exe', ['/d'], { cwd: worktreePath, windowsHide: true })
      try {
        // cmd's banner proves it already holds the folder; 'spawn' can fire earlier.
        await once(holder.stdout, 'data')
        await expect(removeWorktree(repoPath, worktreePath, true)).rejects.toMatchObject({
          code: 'EBUSY'
        })
        expect(await readFile(join(worktreePath, 'seed.txt'), 'utf8')).toBe('seed\n')
        expect(existsSync(join(worktreePath, '.git'))).toBe(true)
        expect(await isRegistered(worktreePath)).toBe(true)
      } finally {
        const exited = once(holder, 'exit')
        holder.kill()
        await exited
      }
      await removeWorktree(repoPath, worktreePath, true)
      expect(existsSync(worktreePath)).toBe(false)
      expect(await isRegistered(worktreePath)).toBe(false)
    }
  )

  it('keeps the checkout when the pre-delete check refuses', async () => {
    await expect(
      removeWorktree(repoPath, worktreePath, true, {
        beforeCheckoutDelete: async () => {
          throw new Error('different checkout')
        }
      })
    ).rejects.toThrow('different checkout')

    expect(existsSync(worktreePath)).toBe(true)
    expect(await isRegistered(worktreePath)).toBe(true)
  })

  // Git alone deletes the other files and forgets the worktree before it reports the blocked folder.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'deletes nothing while a folder inside the checkout is protected',
    async () => {
      const blocked = join(worktreePath, 'data', 'db')
      await mkdir(blocked, { recursive: true })
      await writeFile(join(blocked, 'rows'), 'x')
      await writeFile(join(worktreePath, 'notes.txt'), 'unsaved')
      const deleteWorktree = async () => {
        const row = (await listWorktreesStrict(repoPath)).find((entry) => !entry.isMainWorktree)
        await prepareRegisteredLocalWorktreeRemoval({
          repo: { id: 'repo', path: repoPath, displayName: 'Repo', badgeColor: '', addedAt: 0 },
          registeredWorktree: row!,
          force: true,
          localOptions: {},
          hasLocalOptions: false,
          linkedPaths: []
        })
        await removeWorktree(repoPath, worktreePath, true)
      }
      await chmod(blocked, 0o555)
      try {
        await expect(deleteWorktree()).rejects.toThrow(blocked)
        expect(await readFile(join(worktreePath, 'notes.txt'), 'utf8')).toBe('unsaved')
        expect(await isRegistered(worktreePath)).toBe(true)
      } finally {
        await chmod(blocked, 0o755)
      }
      await deleteWorktree()
      expect(existsSync(worktreePath)).toBe(false)
    }
  )

  it.skipIf(process.platform !== 'linux' || process.getuid?.() === 0).each([
    { kind: 'an unreadable empty folder', refusal: 'could not be read (EACCES)' },
    { kind: 'a mounted folder that answers', refusal: 'is a mounted drive' },
    { kind: 'a submodule folder on a drive that never answers', refusal: 'is a mounted drive' },
    { kind: 'a link in place of the checkout', refusal: 'is a link to another checkout' }
  ])('deletes nothing when it refuses $kind', async ({ kind, refusal }) => {
    const folder = join(worktreePath, 'folder')
    const moved = join(scratchDir, 'moved')
    await mkdir(folder)
    await writeFile(join(worktreePath, 'notes.txt'), 'unsaved')
    const row = (await listWorktreesStrict(repoPath)).find((entry) => !entry.isMainWorktree)
    if (kind.startsWith('an unreadable')) {
      await chmod(folder, 0)
    } else if (kind.startsWith('a mounted')) {
      await writeFile(join(folder, 'kept.txt'), 'on the drive')
      vi.mocked(transparentFs.readUtf8File).mockResolvedValueOnce(
        `36 21 0:50 / ${folder} rw - fuse.sshfs host rw`
      )
    } else if (kind.startsWith('a submodule')) {
      const head = (await git(['rev-parse', 'HEAD'], repoPath)).trim()
      await git(['update-index', '--add', '--cacheinfo', `160000,${head},folder`], worktreePath)
      vi.mocked(transparentFs.readUtf8File).mockResolvedValueOnce(
        `36 21 0:50 / ${folder} rw - fuse.sshfs host rw`
      )
      const isMissing = vi.mocked(worktreeRemovalSafety.isWorktreePathMissing)
      isMissing.mockImplementation(() => new Promise(() => {}))
      onTestFinished(() => void isMissing.mockReset())
    } else {
      await rename(worktreePath, moved)
      await symlink(moved, worktreePath)
    }
    const deleteWorktree = async () => {
      await prepareRegisteredLocalWorktreeRemoval({
        repo: { id: 'repo', path: repoPath, displayName: 'Repo', badgeColor: '', addedAt: 0 },
        registeredWorktree: row!,
        force: true,
        localOptions: {},
        hasLocalOptions: false,
        linkedPaths: []
      })
      await removeWorktree(repoPath, worktreePath, true)
    }

    await expect(deleteWorktree()).rejects.toThrow(refusal)
    expect(existsSync(folder)).toBe(true)
    expect(await readFile(join(worktreePath, 'notes.txt'), 'utf8')).toBe('unsaved')
    expect(existsSync(join(folder, 'kept.txt'))).toBe(kind.startsWith('a mounted'))
    expect(await isRegistered(worktreePath)).toBe(true)
  })

  it.runIf(process.platform === 'linux')(
    'lets an archive script unmount a drive before the delete refuses it',
    async () => {
      const row = (await listWorktreesStrict(repoPath)).find((entry) => !entry.isMainWorktree)
      const check = (beforeArchive: boolean) => {
        vi.mocked(transparentFs.readUtf8File).mockResolvedValueOnce(
          `36 21 0:50 / ${join(worktreePath, 'folder')} rw - fuse.sshfs host rw`
        )
        return prepareRegisteredLocalWorktreeRemoval({
          repo: { id: 'repo', path: repoPath, displayName: 'Repo', badgeColor: '', addedAt: 0 },
          registeredWorktree: row!,
          force: false,
          localOptions: {},
          hasLocalOptions: false,
          linkedPaths: [],
          beforeArchive
        })
      }
      expect(await check(true)).not.toBeNull()
      await expect(check(false)).rejects.toThrow('is a mounted drive')
    }
  )

  it('keeps a new file that status.showUntrackedFiles=no hides from Git', async () => {
    await git(['config', 'status.showUntrackedFiles', 'no'], repoPath)
    const file = join(worktreePath, 'notes.txt')
    await writeFile(file, 'only copy\n')

    await expect(removeWorktree(repoPath, worktreePath, false)).rejects.toThrow()
    expect(await readFile(file, 'utf8')).toBe('only copy\n')

    await unlink(file)
    await removeWorktree(repoPath, worktreePath, false)
    expect(existsSync(worktreePath)).toBe(false)
  })

  it('checks identity only after a queued delete acquires its slot', async () => {
    let releaseSlots!: () => void
    const held = new Promise<void>((resolve) => {
      releaseSlots = resolve
    })
    const holders = Array.from({ length: WORKTREE_DELETE_CONCURRENCY }, () =>
      runUnderWorktreeDeleteLimit(() => held)
    )
    let replaced = false
    const removal = removeWorktree(repoPath, worktreePath, true, {
      beforeCheckoutDelete: async () => {
        if (replaced) {
          throw new Error('different checkout')
        }
      }
    })
    try {
      await vi.waitFor(() => expect(_queuedWorktreeDeletesForTests()).toBe(1))
    } finally {
      // Swapped while the request queued for a slot; always free the slots so a failed wait cannot starve later tests.
      replaced = true
      releaseSlots()
    }
    await Promise.all(holders)

    await expect(removal).rejects.toThrow('different checkout')
    expect(existsSync(worktreePath)).toBe(true)
  })

  it('preserves a branch whose only unmerged commit is empty', async () => {
    await git(['commit', '--allow-empty', '-qm', 'unique empty commit'], worktreePath)
    const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()

    const result = await removeWorktree(repoPath, worktreePath, false)

    expect(existsSync(worktreePath)).toBe(false)
    expect(await isRegistered(worktreePath)).toBe(false)
    expect(result).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'preserved',
      preservedBranch: { branchName: 'feature', head }
    })
    expect((await git(['rev-parse', 'refs/heads/feature'], repoPath)).trim()).toBe(head)
  })

  it('still deletes a squash-merged branch with net file changes', async () => {
    await writeFile(join(worktreePath, 'seed.txt'), 'feature change\n')
    await git(['commit', '-qam', 'change seed'], worktreePath)
    await git(['merge', '--squash', 'feature'], repoPath)
    await git(['commit', '-qm', 'squash feature'], repoPath)

    expect(await removeWorktree(repoPath, worktreePath, false)).toEqual({
      branchDeleted: true,
      branchDeleteOutcome: 'deleted'
    })
    expect(await git(['branch', '--list', 'feature'], repoPath)).toBe('')
  })

  async function addSubmoduleCheckoutWithLocalCommit(): Promise<{
    subWorktreePath: string
    vendorPath: string
    localCommit: string
  }> {
    const emptyCommit = ['-c', 'user.name=o', '-c', 'user.email=o@example.invalid', 'commit']
    const originPath = join(scratchDir, 'origin')
    await mkdir(originPath)
    await git(['init', '-q'], originPath)
    await git([...emptyCommit, '-q', '--allow-empty', '-m', 'origin'], originPath)
    await git(
      ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', originPath, 'vendor'],
      repoPath
    )
    await git(['commit', '-qm', 'add vendor'], repoPath)
    const subWorktreePath = join(workspaceRoot, 'repo', 'with-sub')
    await git(['worktree', 'add', '-q', subWorktreePath, '-b', 'with-sub'], repoPath)
    await git(
      ['-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init'],
      subWorktreePath
    )
    const vendorPath = join(subWorktreePath, 'vendor')
    await git([...emptyCommit, '-q', '--allow-empty', '-m', 'local only'], vendorPath)
    const localCommit = (await git(['rev-parse', 'HEAD'], vendorPath)).trim()
    return { subWorktreePath, vendorPath, localCommit }
  }

  it('preserves a submodule commit until forced deletion', async () => {
    // Force deletion can destroy submodule-only commits; preserve Git's refusal.
    const { subWorktreePath, vendorPath, localCommit } = await addSubmoduleCheckoutWithLocalCommit()
    // Recorded by the parent so its status stays clean.
    await git(['commit', '-qam', 'bump vendor'], subWorktreePath)

    const refusal = await removeWorktree(repoPath, subWorktreePath, false).catch((error) => error)
    expect(refusal).toBeInstanceOf(Error)
    expect(await isRegistered(subWorktreePath)).toBe(true)
    expect((await git(['cat-file', '-t', localCommit], vendorPath)).trim()).toBe('commit')

    await removeWorktree(repoPath, subWorktreePath, true)
    expect(await isRegistered(subWorktreePath)).toBe(false)
  })

  it('refuses a malformed registration whose path exists on disk and keeps checkout files, branch and admin record', async () => {
    const markerPath = join(worktreePath, '.git')
    const marker = await readFile(markerPath, 'utf8')
    const adminPath = marker.trim().replace(/^gitdir: /, '')
    // Git strips literal "/.git" from admin gitdir entries, even on Windows.
    await writeFile(join(adminPath, 'gitdir'), `${markerPath.replaceAll('\\', '/')}/.git\n`)
    await writeFile(join(worktreePath, 'untracked.txt'), 'keep this work\n')
    const row = (await listWorktreesStrict(repoPath)).find((entry) =>
      areWorktreePathsEqual(entry.path, markerPath)
    )
    if (!row) {
      throw new Error('Missing malformed registration')
    }
    expect(await isPrunableGitFileWorktree(row)).toBe(true)

    await expect(
      removeStaleLocalWorktreeRegistration({
        canonicalWorktreePath: row.path,
        repoPath,
        localWorktreeGitOptions: {},
        registeredWorktree: row,
        deleteBranch: true
      })
    ).rejects.toThrow(/git worktree repair.*git worktree prune/)

    expect(await readFile(markerPath, 'utf8')).toBe(marker)
    expect(await readFile(join(worktreePath, 'untracked.txt'), 'utf8')).toBe('keep this work\n')
    expect(await git(['rev-parse', 'refs/heads/feature'], repoPath)).toBe(`${row.head}\n`)
    expect(await isRegistered(markerPath)).toBe(true)
    expect(existsSync(adminPath)).toBe(true)
  })

  it('unregisters a missing worktree without pruning another unreachable worktree record', async () => {
    const otherWorktreePath = join(workspaceRoot, 'repo', 'other-feature')
    await git(['worktree', 'add', '-q', otherWorktreePath, '-b', 'other-feature'], repoPath)
    const otherAdminPath = (await readFile(join(otherWorktreePath, '.git'), 'utf8'))
      .trim()
      .replace(/^gitdir: /, '')

    await removeTree(otherWorktreePath)
    await removeTree(worktreePath)

    const row = (await listWorktreesStrict(repoPath)).find((entry) =>
      areWorktreePathsEqual(entry.path, worktreePath)
    )
    if (!row) {
      throw new Error('Missing stale registration')
    }

    const result = await removeStaleLocalWorktreeRegistration({
      canonicalWorktreePath: row.path,
      repoPath,
      localWorktreeGitOptions: {},
      registeredWorktree: row,
      deleteBranch: true
    })

    expect(result).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'preserved',
      preservedBranch: { branchName: 'feature', head: row.head }
    })
    expect(await isRegistered(worktreePath)).toBe(false)
    expect(await isRegistered(otherWorktreePath)).toBe(true)
    expect(existsSync(otherAdminPath)).toBe(true)
  })

  it('keeps tracked and ignored files if a clean checkout reappears right after the missing check', async () => {
    await writeFile(join(worktreePath, '.gitignore'), 'ignored.log\n')
    await git(['add', '.gitignore'], worktreePath)
    await git(['commit', '-qm', 'ignore log'], worktreePath)
    const ignoredFile = join(worktreePath, 'ignored.log')
    await writeFile(ignoredFile, 'local build artifact\n')
    expect((await git(['status', '--porcelain'], worktreePath)).trim()).toBe('')

    const missingSpy = vi
      .spyOn(worktreeRemovalSafety, 'isWorktreePathMissing')
      .mockResolvedValueOnce(true)
    try {
      await expect(removeMissingWorktreeRegistration(repoPath, worktreePath)).rejects.toThrow(
        /Worktree path appeared during deletion/
      )
    } finally {
      missingSpy.mockRestore()
    }

    expect(existsSync(worktreePath)).toBe(true)
    expect(await readFile(join(worktreePath, 'seed.txt'), 'utf8')).toBe('seed\n')
    expect(await readFile(ignoredFile, 'utf8')).toBe('local build artifact\n')
    expect(await isRegistered(worktreePath)).toBe(true)
  })

  it('refuses to unregister a locked missing worktree', async () => {
    const adminPath = (await readFile(join(worktreePath, '.git'), 'utf8'))
      .trim()
      .replace(/^gitdir: /, '')
    await git(['worktree', 'lock', '--reason', 'on external drive', worktreePath], repoPath)
    await removeTree(worktreePath)

    await expect(removeMissingWorktreeRegistration(repoPath, worktreePath)).rejects.toThrow(
      /cannot remove a locked working tree.*on external drive/
    )
    expect(await isRegistered(worktreePath)).toBe(true)
    expect(existsSync(adminPath)).toBe(true)
  })

  it('refuses and preserves metadata if git worktree repair moves the record during the missing check', async () => {
    const movedPath = join(workspaceRoot, 'repo', 'feature-moved')
    const adminPath = (await readFile(join(worktreePath, '.git'), 'utf8'))
      .trim()
      .replace(/^gitdir: /, '')
    await rename(worktreePath, movedPath)

    const missingSpy = vi
      .spyOn(worktreeRemovalSafety, 'isWorktreePathMissing')
      .mockImplementationOnce(async () => {
        await git(['worktree', 'repair', movedPath], repoPath)
        return true
      })
    try {
      await expect(removeMissingWorktreeRegistration(repoPath, worktreePath)).rejects.toThrow(
        /Worktree registration changed during deletion/
      )
    } finally {
      missingSpy.mockRestore()
    }

    expect(existsSync(adminPath)).toBe(true)
    expect(await isRegistered(movedPath)).toBe(true)
  })

  it.skipIf(process.platform === 'win32')(
    'unregisters a dead worktree whose non-empty directory lost its .git link while keeping untouched files and unmerged branch',
    async () => {
      await writeFile(join(worktreePath, 'unmerged.txt'), 'unmerged commit\n')
      await git(['add', 'unmerged.txt'], worktreePath)
      await git(['commit', '-qm', 'unmerged commit'], worktreePath)
      const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()

      await unlink(join(worktreePath, '.git'))
      await writeFile(join(worktreePath, 'leftover.txt'), 'do not delete\n')

      const result = await removeWorktree(repoPath, worktreePath, false)

      expect(result).toEqual({
        branchDeleted: false,
        branchDeleteOutcome: 'preserved',
        preservedBranch: { branchName: 'feature', head }
      })
      expect(await isRegistered(worktreePath)).toBe(false)
      expect(await readFile(join(worktreePath, 'leftover.txt'), 'utf8')).toBe('do not delete\n')
      expect(await git(['rev-parse', 'refs/heads/feature'], repoPath)).toBe(`${head}\n`)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'unregisters a dead worktree whose path is now a symlink without removing the symlink or target',
    async () => {
      const targetDir = join(scratchDir, 'external-target')
      await mkdir(targetDir, { recursive: true })
      await writeFile(join(targetDir, 'keep.txt'), 'important\n')
      await removeTree(worktreePath)
      await symlink(targetDir, worktreePath)

      await expect(removeWorktree(repoPath, worktreePath, false)).resolves.toEqual({
        branchDeleted: true,
        branchDeleteOutcome: 'deleted'
      })

      expect(await isRegistered(worktreePath)).toBe(false)
      expect(existsSync(worktreePath)).toBe(true)
      expect(await readFile(join(targetDir, 'keep.txt'), 'utf8')).toBe('important\n')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'refuses prunable registration cleanup when another checkout with a .git file occupies the path',
    async () => {
      const otherRepoPath = join(scratchDir, 'other-repo')
      await mkdir(otherRepoPath, { recursive: true })
      await git(['init', '-q'], otherRepoPath)
      await git(['config', 'user.email', 'test@example.invalid'], otherRepoPath)
      await git(['config', 'user.name', 'Test'], otherRepoPath)
      await writeFile(join(otherRepoPath, 'other.txt'), 'other\n')
      await git(['add', '-A'], otherRepoPath)
      await git(['commit', '-qm', 'other'], otherRepoPath)

      const adminPath = (await readFile(join(worktreePath, '.git'), 'utf8'))
        .trim()
        .replace(/^gitdir: /, '')
      await removeTree(worktreePath)
      await git(['worktree', 'add', '-q', worktreePath, '-b', 'other-branch'], otherRepoPath)

      expect(await removePrunableWorktreeRegistration(repoPath, worktreePath)).toBe('has-marker')
      expect(await isRegistered(worktreePath)).toBe(true)
      expect(existsSync(adminPath)).toBe(true)
      expect(await readFile(join(worktreePath, 'other.txt'), 'utf8')).toBe('other\n')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'preserves a dead worktree admin submodule store on non-force delete and removes it with force',
    async () => {
      const adminPath = (await readFile(join(worktreePath, '.git'), 'utf8'))
        .trim()
        .replace(/^gitdir: /, '')
      await mkdir(join(adminPath, 'modules', 'vendor'), { recursive: true })
      await writeFile(join(adminPath, 'modules', 'vendor', 'HEAD'), 'ref: refs/heads/main\n')
      await unlink(join(worktreePath, '.git'))
      await writeFile(join(worktreePath, 'leftover.txt'), 'keep\n')

      await expect(
        removeWorktree(repoPath, worktreePath, false, { forbidAnyMarker: true })
      ).rejects.toThrow(/working trees containing submodules cannot be moved or removed/)
      expect(await isRegistered(worktreePath)).toBe(true)
      expect(existsSync(join(adminPath, 'modules', 'vendor', 'HEAD'))).toBe(true)

      await expect(
        removeWorktree(repoPath, worktreePath, true, { forbidAnyMarker: true })
      ).resolves.toEqual({
        branchDeleted: true,
        branchDeleteOutcome: 'deleted'
      })
      expect(await isRegistered(worktreePath)).toBe(false)
      expect(await readFile(join(worktreePath, 'leftover.txt'), 'utf8')).toBe('keep\n')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'refuses a markerless admission if a checkout is restored at the path before removeWorktree runs',
    async () => {
      await writeFile(join(worktreePath, 'important.txt'), 'restored work\n')

      await expect(
        removeWorktree(repoPath, worktreePath, true, { forbidAnyMarker: true })
      ).rejects.toThrow('A different checkout is now at')
      expect(await isRegistered(worktreePath)).toBe(true)
      expect(await readFile(join(worktreePath, 'important.txt'), 'utf8')).toBe('restored work\n')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'does not unregister or delete the branch when a live worktree fails mid-delete leaving a non-empty folder',
    async () => {
      if (process.getuid?.() !== 0) {
        const lockedSubdir = join(worktreePath, 'locked-sub')
        await mkdir(lockedSubdir, { recursive: true })
        await writeFile(join(lockedSubdir, 'busy.txt'), 'keep\n')
        await chmod(lockedSubdir, 0o555)
        try {
          // Real git worktree remove fails partway; merged branch must survive when files remain.
          await expect(removeWorktree(repoPath, worktreePath, true)).rejects.toThrow()
          expect(await git(['branch', '--list', 'feature'], repoPath)).toContain('feature')
          expect(existsSync(join(lockedSubdir, 'busy.txt'))).toBe(true)
        } finally {
          await chmod(lockedSubdir, 0o755).catch(() => {})
        }
      }

      // Directly verify mid-delete fallback refuses to swallow ENOTEMPTY when requireDirectoryRemoved is set.
      const wt2 = join(workspaceRoot, 'repo', 'feature-mid-delete')
      await git(['worktree', 'add', '-q', wt2, '-b', 'feature-mid-delete'], repoPath)
      await unlink(join(wt2, '.git'))
      await writeFile(join(wt2, 'remaining.txt'), 'busy\n')

      expect(
        await removePrunableWorktreeRegistration(repoPath, wt2, { requireDirectoryRemoved: true })
      ).toBe('directory-remains')
      expect(
        await tryRecoverMissingGitLinkRemovalError({
          repoPath,
          targetPath: wt2,
          originalError: new Error('ENOTEMPTY'),
          options: { force: true },
          requireDirectoryRemoved: true
        })
      ).toBe(false)
      expect(await isRegistered(wt2)).toBe(true)
      expect(await git(['branch', '--list', 'feature-mid-delete'], repoPath)).toContain(
        'feature-mid-delete'
      )
    }
  )
})

describe('localBranchExists against the real Git binary', () => {
  async function createBrokenBranch(): Promise<string> {
    const head = (await git(['rev-parse', 'HEAD'], repoPath)).trim()
    await git(['branch', 'broken'], repoPath)
    // show-ref exits 128, not 1, for a ref whose object is missing.
    await writeFile(
      join(repoPath, '.git', 'refs', 'heads', 'broken'),
      'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef\n'
    )
    return head
  }

  it('fails branch cleanup on a broken ref instead of skipping it', async () => {
    const head = await createBrokenBranch()
    await expect(
      deleteBranchOfUnregisteredWorktree(
        repoPath,
        join(scratchDir, 'gone'),
        { name: 'broken', head },
        {}
      )
    ).rejects.toThrow(/bad ref/)
  })
})

describe('forceDeleteLocalBranch against the real Git binary', () => {
  it('refuses to delete a symref branch whose target is checked out in a worktree', async () => {
    const head = (await git(['rev-parse', 'refs/heads/feature'], repoPath)).trim()
    await git(['symbolic-ref', 'refs/heads/feature-alias', 'refs/heads/feature'], repoPath)

    await expect(forceDeleteLocalBranch(repoPath, 'feature-alias', head)).rejects.toThrow(
      /checked out in another worktree/
    )
    expect((await git(['rev-parse', 'refs/heads/feature'], repoPath)).trim()).toBe(head)
  })

  it('restores the branch ref if a concurrent worktree checks it out during update-ref -d', async () => {
    const head = (await git(['rev-parse', 'HEAD'], repoPath)).trim()
    await git(['branch', 'raced'], repoPath)
    const racingWorktree = join(workspaceRoot, 'repo', 'raced-wt')

    await expect(
      forceDeleteLocalBranch(repoPath, 'raced', head, async (args, cwd) => {
        const result = await execFileAsync('git', args, { cwd })
        if (args[0] === 'update-ref' && args.includes('-d')) {
          await git(['worktree', 'add', '-q', '--detach', racingWorktree], repoPath)
          const racedAdmin = (await readFile(join(racingWorktree, '.git'), 'utf8'))
            .trim()
            .replace(/^gitdir: /, '')
          await writeFile(join(racedAdmin, 'HEAD'), 'ref: refs/heads/raced\n')
        }
        return result
      })
    ).rejects.toThrow(/checked out in another worktree/)
    expect((await git(['rev-parse', 'refs/heads/raced'], repoPath)).trim()).toBe(head)
  })
})
