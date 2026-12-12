// Real Git verifies submodule removal/refusal behavior.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'

import { listWorktreesStrict } from '../catalog/worktree-listing'
import { removeWorktree } from './worktree-removal'
import { assertWorktreeCleanForRemoval } from './worktree-removal-preflight'
import { areWorktreePathsEqual } from '../catalog/worktree-path-comparison'

const execFileAsync = promisify(execFile)

installRealWorkerThreadChildProcesses()

let scratchDir = ''
let repoPath = ''
let workspaceRoot = ''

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
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-submodule-removal-')))
  repoPath = join(scratchDir, 'repo')
  workspaceRoot = join(scratchDir, 'workspaces')
  await mkdir(repoPath, { recursive: true })
  await mkdir(join(workspaceRoot, 'repo'), { recursive: true })
  await git(['init', '-q'], repoPath)
  await git(['config', 'user.email', 'removal@example.invalid'], repoPath)
  await git(['config', 'user.name', 'Worktree Removal'], repoPath)
  await git(['config', 'core.autocrlf', 'false'], repoPath)
  await git(['config', 'maintenance.auto', 'false'], repoPath)
  await git(['config', 'gc.auto', '0'], repoPath)
  await writeFile(join(repoPath, 'seed.txt'), 'seed\n')
  await git(['add', '-A'], repoPath)
  await git(['commit', '-qm', 'seed'], repoPath)
})

afterEach(async () => {
  await removeTree(scratchDir)
})

describe('submodule worktree removal against the real Git binary', () => {
  async function addSubmoduleCheckoutWithLocalCommit(submodulePath = 'vendor'): Promise<{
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
      ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', originPath, submodulePath],
      repoPath
    )
    await git(['commit', '-qm', 'add vendor'], repoPath)
    const subWorktreePath = join(workspaceRoot, 'repo', 'with-sub')
    await git(['worktree', 'add', '-q', subWorktreePath, '-b', 'with-sub'], repoPath)
    await git(
      ['-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init'],
      subWorktreePath
    )
    const vendorPath = join(subWorktreePath, submodulePath)
    await git([...emptyCommit, '-q', '--allow-empty', '-m', 'local only'], vendorPath)
    const localCommit = (await git(['rev-parse', 'HEAD'], vendorPath)).trim()
    return { subWorktreePath, vendorPath, localCommit }
  }

  it('refuses in preflight a clean checkout whose submodule commit lives only in the private store', async () => {
    const { subWorktreePath, vendorPath, localCommit } = await addSubmoduleCheckoutWithLocalCommit()
    // Recorded by the parent so its status stays clean.
    await git(['commit', '-qam', 'bump vendor'], subWorktreePath)

    // Refusal must happen in preflight, before any terminal teardown.
    await expect(assertWorktreeCleanForRemoval(subWorktreePath)).rejects.toThrow(
      'working trees containing submodules cannot be moved or removed'
    )
    const refusal = await removeWorktree(repoPath, subWorktreePath, false).catch((error) => error)
    expect(refusal).toBeInstanceOf(Error)
    expect(await isRegistered(subWorktreePath)).toBe(true)
    expect((await git(['cat-file', '-t', localCommit], vendorPath)).trim()).toBe('commit')
  })

  // Windows native removal still refuses submodules by design; the Git path covers macOS/Linux.
  it.runIf(process.platform !== 'win32')(
    'removes a clean checkout once its submodule commit is pushed',
    async () => {
      const { subWorktreePath, vendorPath, localCommit } =
        await addSubmoduleCheckoutWithLocalCommit()
      await git(['commit', '-qam', 'bump vendor'], subWorktreePath)
      await git(['push', '-q', 'origin', 'HEAD:refs/heads/pushed-work'], vendorPath)
      await git(['fetch', '-q', 'origin'], vendorPath)

      await expect(assertWorktreeCleanForRemoval(subWorktreePath)).resolves.toBeUndefined()
      await removeWorktree(repoPath, subWorktreePath, false)
      expect(await isRegistered(subWorktreePath)).toBe(false)
      expect((await git(['cat-file', '-t', localCommit], join(scratchDir, 'origin'))).trim()).toBe(
        'commit'
      )
    }
  )

  it('still refuses a dirty submodule checkout and leaves it untouched', async () => {
    const { subWorktreePath, vendorPath } = await addSubmoduleCheckoutWithLocalCommit()
    await git(['commit', '-qam', 'bump vendor'], subWorktreePath)
    await writeFile(join(vendorPath, 'dirty.txt'), 'keep this work\n')

    await expect(assertWorktreeCleanForRemoval(subWorktreePath)).rejects.toThrow(
      'Worktree has uncommitted or untracked changes, and it contains submodules.'
    )
    const refusal = await removeWorktree(repoPath, subWorktreePath, false).catch((error) => error)
    expect(refusal).toBeInstanceOf(Error)
    expect(await isRegistered(subWorktreePath)).toBe(true)
    expect(await readFile(join(vendorPath, 'dirty.txt'), 'utf8')).toBe('keep this work\n')
  })

  it('still refuses when the private-only submodule commit is on a branch', async () => {
    const { subWorktreePath, vendorPath, localCommit } = await addSubmoduleCheckoutWithLocalCommit()
    await git(['checkout', '-qb', 'work'], vendorPath)
    await git(['commit', '-qam', 'bump vendor'], subWorktreePath)

    await expect(assertWorktreeCleanForRemoval(subWorktreePath)).rejects.toThrow(
      'working trees containing submodules cannot be moved or removed'
    )
    const refusal = await removeWorktree(repoPath, subWorktreePath, false).catch((error) => error)
    expect(refusal).toBeInstanceOf(Error)
    expect(await isRegistered(subWorktreePath)).toBe(true)
    expect((await git(['cat-file', '-t', localCommit], vendorPath)).trim()).toBe('commit')
  })

  it('still refuses when the private-only submodule history is a stash', async () => {
    const { subWorktreePath, vendorPath } = await addSubmoduleCheckoutWithLocalCommit()
    // Reachable HEAD + recorded gitlink first, so the stash is the only private tip.
    await git(['push', '-q', 'origin', 'HEAD:refs/heads/pushed-work'], vendorPath)
    await git(['fetch', '-q', 'origin'], vendorPath)
    await git(['commit', '-qam', 'bump vendor'], subWorktreePath)
    await writeFile(join(vendorPath, 'stashme.txt'), 'wip\n')
    await git(['stash', 'push', '-q', '-u', '-m', 'wip'], vendorPath)

    await expect(assertWorktreeCleanForRemoval(subWorktreePath)).rejects.toThrow(
      'working trees containing submodules cannot be moved or removed'
    )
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

    await expect(assertWorktreeCleanForRemoval(subWorktreePath)).rejects.toThrow(
      'working trees containing submodules cannot be moved or removed'
    )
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

  it('still refuses a deinitialized slash-named submodule whose private store keeps a local branch', async () => {
    const { subWorktreePath, vendorPath, localCommit } =
      await addSubmoduleCheckoutWithLocalCommit('third_party/lib')
    await git(['checkout', '-qb', 'work'], vendorPath)
    await git(['commit', '-qam', 'bump vendor'], subWorktreePath)
    await git(['submodule', 'deinit', '--all'], subWorktreePath)
    expect(existsSync(join(vendorPath, '.git'))).toBe(false)

    await expect(assertWorktreeCleanForRemoval(subWorktreePath)).rejects.toThrow(
      'working trees containing submodules cannot be moved or removed'
    )
    const refusal = await removeWorktree(repoPath, subWorktreePath, false).catch((error) => error)
    expect(refusal).toBeInstanceOf(Error)
    expect(await isRegistered(subWorktreePath)).toBe(true)
    const store = join(repoPath, '.git', 'worktrees', 'with-sub', 'modules', 'third_party', 'lib')
    expect((await git(['--git-dir', store, 'cat-file', '-t', localCommit], repoPath)).trim()).toBe(
      'commit'
    )
  })

  it.runIf(process.platform !== 'win32')(
    'removes a clean slash-named submodule checkout once its commit is pushed',
    async () => {
      const { subWorktreePath, vendorPath, localCommit } =
        await addSubmoduleCheckoutWithLocalCommit('third_party/lib')
      await git(['commit', '-qam', 'bump vendor'], subWorktreePath)
      await git(['push', '-q', 'origin', 'HEAD:refs/heads/pushed-work'], vendorPath)
      await git(['fetch', '-q', 'origin'], vendorPath)

      await expect(assertWorktreeCleanForRemoval(subWorktreePath)).resolves.toBeUndefined()
      await removeWorktree(repoPath, subWorktreePath, false)
      expect(await isRegistered(subWorktreePath)).toBe(false)
      expect((await git(['cat-file', '-t', localCommit], join(scratchDir, 'origin'))).trim()).toBe(
        'commit'
      )
    }
  )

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
    // Reachable outer HEAD first, so the inner commit is the only private tip.
    await git(['push', '-q', 'origin', 'HEAD:refs/heads/pushed-outer'], join(nestedWt, 'outer'))
    await git(['fetch', '-q', 'origin'], join(nestedWt, 'outer'))
    expect(
      await git(
        ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'],
        nestedWt
      ).then((stdout) => stdout.trim())
    ).toBe('')

    await expect(assertWorktreeCleanForRemoval(nestedWt)).rejects.toThrow(
      'working trees containing submodules cannot be moved or removed'
    )
    const refusal = await removeWorktree(nestedRepo, nestedWt, false).catch((error) => error)
    expect(refusal).toBeInstanceOf(Error)
    expect(
      (await listWorktreesStrict(nestedRepo)).some((worktree) =>
        areWorktreePathsEqual(worktree.path, nestedWt)
      )
    ).toBe(true)
    expect((await git(['cat-file', '-t', innerLocal], innerWt)).trim()).toBe('commit')
  })
})
