// Real Git verifies deletion/refusal behavior.
import { execFile, execFileSync } from 'node:child_process'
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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'

import {
  doesLinkedWorktreeAdminMatchPath,
  findLinkedWorktreeGitDirectory,
  isAnyBranchReservedByWorktreeOperation
} from '../../../../shared/git/worktrees/git-worktree-admin'
import { parseWorktreeList } from '../../../../shared/git/worktrees/git-worktree-porcelain-parser'
import { translateWslOutputPath } from '../../command-runner/host-routing/wsl-path-translation'
import { settleWslAutomountRoot } from '../../../wsl/filesystem/wsl-automount-root'
import { listWorktreesStrict } from '../catalog/worktree-listing'
import { forceDeleteLocalBranch } from './worktree-branch-removal'
import {
  deleteBranchOfUnregisteredWorktree,
  localBranchExists,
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
import { assertWorktreeCleanForRemoval } from './worktree-removal-preflight'
import { areWorktreePathsEqual } from '../catalog/worktree-path-comparison'
import { isPrunableGitFileWorktree } from '../../../workspaces/removal/worktree-prunable-git-file'
import { removeStaleLocalWorktreeRegistration } from '../../../workspaces/removal/local-worktree-removal-recovery'
import * as worktreeRemovalSafety from '../../../workspaces/removal/worktree-removal-safety'

vi.mock('../../../workspaces/removal/worktree-removal-safety', { spy: true })
import {
  sweepStaleWorktreeTrash,
  WORKTREE_TRASH_DIR_NAME
} from '../../../workspaces/removal/worktree-trash'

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
    'reports a checkout recreated during Windows branch cleanup',
    async () => {
      await expect(
        removeWorktree(repoPath, worktreePath, true, {
          observeChildTermination: (_terminated, writes) => {
            if (writes && !existsSync(worktreePath)) {
              execFileSync('git', ['worktree', 'add', '-q', worktreePath, '-b', 'replacement'], {
                cwd: repoPath
              })
            }
          }
        })
      ).rejects.toThrow(/Worktree path appeared during deletion/)
      expect(await readFile(join(worktreePath, 'seed.txt'), 'utf8')).toBe('seed\n')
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
    'frees the branch after ordinary Windows removal',
    async () => {
      await removeWorktree(repoPath, worktreePath, false, { deleteBranch: false })

      expect(existsSync(worktreePath)).toBe(false)
      expect(await isRegistered(worktreePath)).toBe(false)
      await git(['branch', '-d', 'feature'], repoPath)
    }
  )

  it('unregisters the target when an unrelated Git backlink is a directory', async () => {
    const malformedBacklink = join(repoPath, '.git', 'worktrees', 'malformed', 'gitdir')
    await mkdir(malformedBacklink, { recursive: true })

    if (process.platform === 'win32') {
      await removeWorktree(repoPath, worktreePath, false, { deleteBranch: false })
    } else {
      await removeTree(worktreePath)
      await removeMissingWorktreeRegistration(repoPath, worktreePath)
    }

    expect(await isRegistered(worktreePath)).toBe(false)
    expect(existsSync(malformedBacklink)).toBe(true)
    await git(['branch', '-d', 'feature'], repoPath)
  })

  it('matches Git branch reservation with a directory in a sibling record', async () => {
    await mkdir(join(repoPath, '.git', 'worktrees', 'malformed', 'gitdir'), { recursive: true })
    await git(['bisect', 'start'], worktreePath)
    await git(['checkout', '--detach'], worktreePath)

    const listed = parseWorktreeList(await git(['worktree', 'list', '--porcelain'], repoPath))
    expect(listed).toHaveLength(2)
    expect(listed.find((row) => areWorktreePathsEqual(row.path, worktreePath))?.branch).toBe('')
    expect(await isAnyBranchReservedByWorktreeOperation(repoPath, ['feature'], listed)).toBe(true)
    await expect(git(['branch', '-d', 'feature'], repoPath)).rejects.toThrow()

    await git(['bisect', 'reset', 'HEAD'], worktreePath)
    expect(await isAnyBranchReservedByWorktreeOperation(repoPath, ['feature'], listed)).toBe(false)
    await git(['branch', '-d', 'feature'], repoPath)
  })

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

  it('preserves unmerged commits that cancel out their file changes', async () => {
    await writeFile(join(worktreePath, 'seed.txt'), 'temporary change\n')
    await git(['commit', '-qam', 'change seed'], worktreePath)
    await git(['revert', '--no-edit', 'HEAD'], worktreePath)
    const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()

    const result = await removeWorktree(repoPath, worktreePath, false)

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

  it('still refuses a clean checkout whose submodule commit lives only in the private store', async () => {
    const { subWorktreePath, vendorPath, localCommit } = await addSubmoduleCheckoutWithLocalCommit()
    // Recorded by the parent so its status stays clean.
    await git(['commit', '-qam', 'bump vendor'], subWorktreePath)
    await expect(assertWorktreeCleanForRemoval(subWorktreePath)).resolves.toBeUndefined()

    const refusal = await removeWorktree(repoPath, subWorktreePath, false).catch((error) => error)
    expect(refusal).toBeInstanceOf(Error)
    expect(await isRegistered(subWorktreePath)).toBe(true)
    expect((await git(['cat-file', '-t', localCommit], vendorPath)).trim()).toBe('commit')
  })

  it('removes a clean checkout once its submodule commit is pushed', async () => {
    const { subWorktreePath, vendorPath, localCommit } = await addSubmoduleCheckoutWithLocalCommit()
    await git(['commit', '-qam', 'bump vendor'], subWorktreePath)
    await git(['push', '-q', 'origin', 'HEAD:refs/heads/pushed-work'], vendorPath)
    await git(['fetch', '-q', 'origin'], vendorPath)

    await removeWorktree(repoPath, subWorktreePath, false)
    expect(await isRegistered(subWorktreePath)).toBe(false)
    expect(
      (await git(['cat-file', '-t', localCommit], join(scratchDir, 'origin'))).trim()
    ).toBe('commit')
  })

  it('still refuses a dirty submodule checkout and leaves it untouched', async () => {
    const { subWorktreePath, vendorPath } = await addSubmoduleCheckoutWithLocalCommit()
    await git(['commit', '-qam', 'bump vendor'], subWorktreePath)
    await writeFile(join(vendorPath, 'dirty.txt'), 'keep this work\n')

    const refusal = await removeWorktree(repoPath, subWorktreePath, false).catch((error) => error)
    expect(refusal).toBeInstanceOf(Error)
    expect(await isRegistered(subWorktreePath)).toBe(true)
    expect(await readFile(join(vendorPath, 'dirty.txt'), 'utf8')).toBe('keep this work\n')
  })

  it('still refuses when the private-only submodule commit is on a branch', async () => {
    const { subWorktreePath, vendorPath, localCommit } = await addSubmoduleCheckoutWithLocalCommit()
    await git(['checkout', '-qb', 'work'], vendorPath)
    await git(['commit', '-qam', 'bump vendor'], subWorktreePath)

    const refusal = await removeWorktree(repoPath, subWorktreePath, false).catch((error) => error)
    expect(refusal).toBeInstanceOf(Error)
    expect(await isRegistered(subWorktreePath)).toBe(true)
    expect((await git(['cat-file', '-t', localCommit], vendorPath)).trim()).toBe('commit')
  })

  it('still refuses when the private-only submodule history is a stash', async () => {
    const { subWorktreePath, vendorPath } = await addSubmoduleCheckoutWithLocalCommit()
    await git(['commit', '-qam', 'bump vendor'], subWorktreePath)
    await writeFile(join(vendorPath, 'stashme.txt'), 'wip\n')
    await git(['stash', 'push', '-q', '-u', '-m', 'wip'], vendorPath)

    const refusal = await removeWorktree(repoPath, subWorktreePath, false).catch((error) => error)
    expect(refusal).toBeInstanceOf(Error)
    expect(await isRegistered(subWorktreePath)).toBe(true)
    expect((await git(['rev-parse', 'refs/stash'], vendorPath)).trim()).toMatch(/^[0-9a-f]{40}$/)
  })

  it('still refuses a deinitialized submodule whose private store keeps a local branch', async () => {
    const { subWorktreePath, vendorPath } = await addSubmoduleCheckoutWithLocalCommit()
    await git(['checkout', '-qb', 'work'], vendorPath)
    await git(['commit', '-qam', 'bump vendor'], subWorktreePath)
    await git(['submodule', 'deinit', '--all'], subWorktreePath)
    expect(existsSync(join(vendorPath, '.git'))).toBe(false)

    const refusal = await removeWorktree(repoPath, subWorktreePath, false).catch((error) => error)
    expect(refusal).toBeInstanceOf(Error)
    expect(await isRegistered(subWorktreePath)).toBe(true)
    const store = join(repoPath, '.git', 'worktrees', 'with-sub', 'modules', 'vendor')
    const refs = await git(
      ['--git-dir', store, '--work-tree', subWorktreePath, 'for-each-ref', '--format=%(refname)'],
      repoPath
    )
    expect(refs).toContain('refs/heads/work')
  })

  it('still refuses a clean checkout whose nested submodule commit lives only in its private store', async () => {
    const identity = ['-c', 'user.name=o', '-c', 'user.email=o@example.invalid']
    const initRepo = async (path: string): Promise<void> => {
      await mkdir(path, { recursive: true })
      await git(['init', '-q'], path)
      await git(['config', 'user.email', 'o@example.invalid'], path)
      await git(['config', 'user.name', 'o'], path)
      await git(['config', 'gc.auto', '0'], path)
    }
    const innerOrigin = join(scratchDir, 'inner-origin')
    await initRepo(innerOrigin)
    await git([...identity, 'commit', '-q', '--allow-empty', '-m', 'inner'], innerOrigin)
    const outerOrigin = join(scratchDir, 'outer-origin')
    await initRepo(outerOrigin)
    await git([...identity, 'commit', '-q', '--allow-empty', '-m', 'outer'], outerOrigin)
    await git(
      ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', innerOrigin, 'inner'],
      outerOrigin
    )
    await git([...identity, 'commit', '-qm', 'add inner'], outerOrigin)
    const nestedRepo = join(scratchDir, 'nested-repo')
    await initRepo(nestedRepo)
    await git(
      ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', outerOrigin, 'outer'],
      nestedRepo
    )
    await git([...identity, 'commit', '-qm', 'add outer'], nestedRepo)
    const nestedWt = join(scratchDir, 'nested-wt')
    await git(['worktree', 'add', '-q', nestedWt, '-b', 'nested-feature'], nestedRepo)
    await git(
      ['-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init', '--recursive'],
      nestedWt
    )
    const innerWt = join(nestedWt, 'outer', 'inner')
    await writeFile(join(innerWt, 'inner.txt'), 'local\n')
    await git([...identity, 'add', '-A'], innerWt)
    await git([...identity, 'commit', '-qm', 'inner local'], innerWt)
    const innerLocal = (await git(['rev-parse', 'HEAD'], innerWt)).trim()
    await git([...identity, 'commit', '-qam', 'bump inner'], join(nestedWt, 'outer'))
    await git([...identity, 'commit', '-qam', 'bump outer'], nestedWt)
    expect(
      (await git(['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'], nestedWt)).trim()
    ).toBe('')

    const refusal = await removeWorktree(nestedRepo, nestedWt, false).catch((error) => error)
    expect(refusal).toBeInstanceOf(Error)
    expect(
      (await listWorktreesStrict(nestedRepo)).some((worktree) =>
        areWorktreePathsEqual(worktree.path, nestedWt)
      )
    ).toBe(true)
    expect((await git(['cat-file', '-t', innerLocal], innerWt)).trim()).toBe('commit')
  })

  it('names a changed file with a non-ASCII name as written when it refuses a dirty checkout', async () => {
    await writeFile(join(worktreePath, '회의록.md'), 'notes\n')

    await expect(assertWorktreeCleanForRemoval(worktreePath)).rejects.toMatchObject({
      stdout: '?? 회의록.md\n'
    })
  })

  // Builds a ~48k-entry real Git index (>10 MiB of ls-files output), which is slow on Windows runners.
  it('finds a checked-out submodule in an index listing larger than the Git output buffer', async () => {
    const blob = (await git(['hash-object', '-w', 'seed.txt'], worktreePath)).trim()
    const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()
    const entries = Array.from(
      { length: 48_000 },
      (_, i) => `100644 ${blob}\t${'nested-directory/'.repeat(12)}file-${i}.txt\n`
    )
    // Sorts last, so the gitlink is only seen after more than 10 MiB of listing.
    entries.push(`160000 ${head}\tzz-vendor\n`)
    const indexInfo = execFileAsync('git', ['update-index', '--index-info'], { cwd: worktreePath })
    indexInfo.child.stdin?.end(entries.join(''))
    await indexInfo
    await mkdir(join(worktreePath, 'zz-vendor', '.git'), { recursive: true })

    await expect(
      assertWorktreeCleanForRemoval(
        worktreePath,
        false,
        {},
        join(repoPath, '.git', 'worktrees', 'feature')
      )
    ).rejects.toThrow('Worktree has uncommitted or untracked changes, and it contains submodules.')
  }, 60_000)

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

  it('allows reusing and deleting the branch after unregistering a missing worktree', async () => {
    await removeTree(worktreePath)
    await removeMissingWorktreeRegistration(repoPath, worktreePath)
    expect(await isRegistered(worktreePath)).toBe(false)

    const reusedPath = join(workspaceRoot, 'repo', 'feature-reused')
    await git(['worktree', 'add', '-q', reusedPath, 'feature'], repoPath)
    expect(await isRegistered(reusedPath)).toBe(true)

    await git(['worktree', 'remove', reusedPath], repoPath)
    await git(['branch', '-d', 'feature'], repoPath)
    expect(await git(['branch', '--list', 'feature'], repoPath)).toBe('')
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

  it('matches and removes a missing worktree record under a custom WSL automount root', async () => {
    const adminPath = (await readFile(join(worktreePath, '.git'), 'utf8'))
      .trim()
      .replace(/^gitdir: /, '')
    await removeTree(worktreePath)
    await writeFile(join(adminPath, 'gitdir'), '/c/feature/.git\n')

    const distro = 'Ubuntu-CustomRoot-Test'
    await settleWslAutomountRoot(distro, { read: async () => '/' })
    const adminOptions = {
      platform: 'win32' as const,
      wslDistro: distro,
      translateGuestPath: (linuxPath: string) =>
        translateWslOutputPath(linuxPath, 'C:\\repo', { wslDistro: distro })
    }

    const found = await findLinkedWorktreeGitDirectory(repoPath, 'C:\\feature', adminOptions)
    expect(found && areWorktreePathsEqual(found, adminPath)).toBe(true)
    expect(await doesLinkedWorktreeAdminMatchPath(adminPath, 'C:\\feature', adminOptions)).toBe(
      true
    )

    await removeTree(found!)
    expect(existsSync(adminPath)).toBe(false)
    expect(await findLinkedWorktreeGitDirectory(repoPath, 'C:\\feature', adminOptions)).toBeNull()
  })

  it('sweeps trash an older release left behind', async () => {
    const stalePath = join(
      workspaceRoot,
      'repo',
      WORKTREE_TRASH_DIR_NAME,
      'wt-1700000000000-deadbeef'
    )
    await mkdir(join(stalePath, 'node_modules'), { recursive: true })

    await sweepStaleWorktreeTrash([workspaceRoot])

    expect(existsSync(stalePath)).toBe(false)
    expect(existsSync(worktreePath)).toBe(true)
  })

  it.skipIf(process.platform === 'win32')(
    'unregisters a dead worktree whose empty directory lost its .git link without pruning sibling unreachable worktrees',
    async () => {
      const otherWorktreePath = join(workspaceRoot, 'repo', 'other-feature')
      await git(['worktree', 'add', '-q', otherWorktreePath, '-b', 'other-feature'], repoPath)
      const otherAdminPath = (await readFile(join(otherWorktreePath, '.git'), 'utf8'))
        .trim()
        .replace(/^gitdir: /, '')
      await removeTree(otherWorktreePath)

      await removeTree(worktreePath)
      await mkdir(worktreePath, { recursive: true })

      await expect(removeWorktree(repoPath, worktreePath, false)).resolves.toEqual({
        branchDeleted: true,
        branchDeleteOutcome: 'deleted'
      })

      expect(existsSync(worktreePath)).toBe(false)
      expect(await isRegistered(worktreePath)).toBe(false)
      expect(await git(['branch', '--list', 'feature'], repoPath)).toBe('')
      expect(await isRegistered(otherWorktreePath)).toBe(true)
      expect(existsSync(otherAdminPath)).toBe(true)
    }
  )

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
    'still refuses a locked dead worktree whose directory lost its .git link',
    async () => {
      const adminPath = (await readFile(join(worktreePath, '.git'), 'utf8'))
        .trim()
        .replace(/^gitdir: /, '')
      await git(['worktree', 'lock', '--reason', 'on external drive', worktreePath], repoPath)
      await unlink(join(worktreePath, '.git'))

      await expect(removeWorktree(repoPath, worktreePath, true)).rejects.toThrow(
        /Worktree is locked by Git\..*on external drive/
      )
      expect(await isRegistered(worktreePath)).toBe(true)
      expect(existsSync(adminPath)).toBe(true)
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
    'unregisters a dead worktree whose path was replaced by a regular file without deleting that file',
    async () => {
      await removeTree(worktreePath)
      await writeFile(worktreePath, 'regular file\n')

      await expect(removeWorktree(repoPath, worktreePath, false)).resolves.toEqual({
        branchDeleted: true,
        branchDeleteOutcome: 'deleted'
      })
      expect(await isRegistered(worktreePath)).toBe(false)
      expect(await readFile(worktreePath, 'utf8')).toBe('regular file\n')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'unregisters a dead worktree whose admin gitdir uses a relative backlink path',
    async () => {
      const relativeWorktree = join(workspaceRoot, 'repo', 'relative-feature')
      await git(['config', 'worktree.useRelativePaths', 'true'], repoPath)
      await git(['worktree', 'add', '-q', relativeWorktree, '-b', 'relative-feature'], repoPath)
      const adminPath = (await readFile(join(relativeWorktree, '.git'), 'utf8'))
        .trim()
        .replace(/^gitdir: /, '')
      const resolvedAdmin = join(relativeWorktree, adminPath)
      const rawBacklink = (await readFile(join(resolvedAdmin, 'gitdir'), 'utf8')).trim()
      expect(rawBacklink.startsWith('..')).toBe(true)

      await unlink(join(relativeWorktree, '.git'))
      await writeFile(join(relativeWorktree, 'keep.txt'), 'relative keep\n')

      await expect(
        removeWorktree(repoPath, relativeWorktree, false, { forbidAnyMarker: true })
      ).resolves.toEqual({
        branchDeleted: true,
        branchDeleteOutcome: 'deleted'
      })
      expect(await isRegistered(relativeWorktree)).toBe(false)
      expect(existsSync(resolvedAdmin)).toBe(false)
      expect(await readFile(join(relativeWorktree, 'keep.txt'), 'utf8')).toBe('relative keep\n')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'preserves an admin submodule store on non-force removeMissingWorktreeRegistration and removes it with force',
    async () => {
      const adminPath = (await readFile(join(worktreePath, '.git'), 'utf8'))
        .trim()
        .replace(/^gitdir: /, '')
      await mkdir(join(adminPath, 'modules', 'vendor'), { recursive: true })
      await writeFile(join(adminPath, 'modules', 'vendor', 'HEAD'), 'ref: refs/heads/main\n')
      await removeTree(worktreePath)

      await expect(removeMissingWorktreeRegistration(repoPath, worktreePath)).rejects.toThrow(
        /working trees containing submodules cannot be moved or removed/
      )
      expect(await isRegistered(worktreePath)).toBe(true)
      expect(existsSync(join(adminPath, 'modules', 'vendor', 'HEAD'))).toBe(true)

      await expect(
        removeMissingWorktreeRegistration(repoPath, worktreePath, { force: true })
      ).resolves.toBeUndefined()
      expect(await isRegistered(worktreePath)).toBe(false)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'refuses a markerless removal if a replacement checkout appears during branch cleanup',
    async () => {
      await unlink(join(worktreePath, '.git'))
      await removeTree(worktreePath)
      const branchCleanupModule = await import('./worktree-branch-removal')
      const branchSpy = vi
        .spyOn(branchCleanupModule, 'deleteBranchAfterWorktreeRemoval')
        .mockImplementationOnce(async () => {
          await git(['worktree', 'add', '-q', worktreePath, '-b', 'replacement-branch'], repoPath)
          await writeFile(join(worktreePath, 'replacement.txt'), 'keep\n')
          return {}
        })
      try {
        await expect(
          removeWorktree(repoPath, worktreePath, false, { forbidAnyMarker: true })
        ).rejects.toThrow('A different checkout is now at')
      } finally {
        branchSpy.mockRestore()
      }
      expect(await isRegistered(worktreePath)).toBe(true)
      expect(await readFile(join(worktreePath, 'replacement.txt'), 'utf8')).toBe('keep\n')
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

  it('reports a missing branch as absent', async () => {
    await expect(localBranchExists(repoPath, 'no-such-branch', {})).resolves.toBe(false)
  })

  it('rejects when Git cannot resolve the branch ref', async () => {
    await createBrokenBranch()
    await expect(localBranchExists(repoPath, 'broken', {})).rejects.toThrow(/bad ref/)
  })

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
