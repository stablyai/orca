// Real Git proves where a detached workspace's commits end up after deletion.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { removeWorktree } from './worktree-removal'

const execFileAsync = promisify(execFile)

installRealWorkerThreadChildProcesses()

let scratchDir = ''
let repoPath = ''
let detachedPath = ''
let seedSha = ''

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout.trim()
}

async function commitInDetached(file: string): Promise<string> {
  await writeFile(join(detachedPath, file), `${file}\n`)
  await git(['add', file], detachedPath)
  await git(['commit', '-qm', file], detachedPath)
  return git(['rev-parse', 'HEAD'], detachedPath)
}

function localBranches(): Promise<string> {
  return git(['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads'], repoPath)
}

beforeEach(async () => {
  // Canonicalize macOS /var temp paths to match Git's /private/var output.
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-detached-removal-')))
  repoPath = join(scratchDir, 'repo')
  detachedPath = join(scratchDir, 'workspaces', 'scratch')
  await mkdir(repoPath, { recursive: true })
  await git(['init', '-q', '-b', 'main'], repoPath)
  await git(['config', 'user.email', 'removal@example.invalid'], repoPath)
  await git(['config', 'user.name', 'Worktree Removal'], repoPath)
  await git(['config', 'gc.auto', '0'], repoPath)
  await git(['config', 'maintenance.auto', 'false'], repoPath)
  await writeFile(join(repoPath, 'seed.txt'), 'seed\n')
  await git(['add', '-A'], repoPath)
  await git(['commit', '-qm', 'seed'], repoPath)
  seedSha = await git(['rev-parse', 'HEAD'], repoPath)
  await git(['worktree', 'add', '-q', '--detach', detachedPath], repoPath)
})

afterEach(async () => {
  await removeTree(scratchDir)
})

describe('deleting a detached worktree against the real Git binary', () => {
  it('keeps commits no ref holds on a new branch', async () => {
    const sha = await commitInDetached('work.txt')

    const result = await removeWorktree(repoPath, detachedPath, true)

    const branchName = `detached-scratch-${sha.slice(0, 7)}`
    expect(result).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'detached',
      preservedBranch: { branchName, head: sha, reason: 'detached-commits' }
    })
    expect(existsSync(detachedPath)).toBe(false)
    expect(await git(['rev-parse', `refs/heads/${branchName}`], repoPath)).toBe(sha)
  })

  it('keeps a commit made after the caller listed the worktree', async () => {
    const sha = await commitInDetached('late.txt')

    const result = await removeWorktree(repoPath, detachedPath, false, {
      knownRemovedWorktree: { branch: '', head: seedSha }
    })

    expect(result.preservedBranch?.head).toBe(sha)
  })

  // Elsewhere Git removes the checkout without comparing HEADs.
  it.runIf(process.platform === 'win32')(
    'refuses when HEAD no longer holds the commit the caller listed',
    async () => {
      const listed = await commitInDetached('work.txt')
      await git(['reset', '-q', '--hard', 'HEAD^'], detachedPath)

      await expect(
        removeWorktree(repoPath, detachedPath, false, {
          knownRemovedWorktree: { branch: '', head: listed }
        })
      ).rejects.toThrow('A different checkout is now at')
      expect(existsSync(detachedPath)).toBe(true)
    }
  )

  it('never moves an existing branch that already has the name', async () => {
    const sha = await commitInDetached('work.txt')
    const taken = `detached-scratch-${sha.slice(0, 7)}`
    await git(['branch', taken, seedSha], repoPath)
    await git(['branch', `${taken}-2/held`, seedSha], repoPath)

    const result = await removeWorktree(repoPath, detachedPath, false)

    expect(result.preservedBranch).toEqual({
      branchName: `${taken}-3`,
      head: sha,
      reason: 'detached-commits'
    })
    expect(await git(['rev-parse', `refs/heads/${taken}`], repoPath)).toBe(seedSha)
  })

  it('reports the recovery command when Git refuses the new branch', async () => {
    const sha = await commitInDetached('work.txt')
    // A competing writer can lock an otherwise free name after selection.
    await writeFile(
      join(repoPath, '.git', 'refs', 'heads', `detached-scratch-${sha.slice(0, 7)}.lock`),
      ''
    )
    const before = await localBranches()

    const result = await removeWorktree(repoPath, detachedPath, true)

    expect(result).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'detached',
      warning: expect.stringContaining(`git branch <name> ${sha}`),
      unsavedDetachedHead: sha
    })
    expect(existsSync(detachedPath)).toBe(false)
    expect(await localBranches()).toBe(before)
  })

  it('creates no branch when the workspace added no commits', async () => {
    const before = await localBranches()

    await expect(removeWorktree(repoPath, detachedPath, false)).resolves.toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'detached'
    })

    expect(await localBranches()).toBe(before)
  })

  it('creates no branch when any ref, such as a review head, already holds the commit', async () => {
    const sha = await commitInDetached('work.txt')
    await git(['update-ref', 'refs/orca/pull/origin/123', sha], repoPath)
    const before = await localBranches()

    await expect(removeWorktree(repoPath, detachedPath, false)).resolves.toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'detached'
    })

    expect(await localBranches()).toBe(before)
  })

  it('keeps commits that only a native-chat checkpoint ref holds', async () => {
    const sha = await commitInDetached('work.txt')
    // Checkpoints are children of HEAD, and the deleted-workspace chat sweep drops their refs.
    const checkpoint = await git(
      ['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'cp'],
      detachedPath
    )
    await git(['update-ref', 'refs/orca/checkpoints/session/turn', checkpoint], repoPath)

    const result = await removeWorktree(repoPath, detachedPath, false)

    expect(result.preservedBranch).toEqual({
      branchName: `detached-scratch-${sha.slice(0, 7)}`,
      head: sha,
      reason: 'detached-commits'
    })
  })

  it('still keeps the commits when a broken ref makes the reachability walk fail', async () => {
    const sha = await commitInDetached('work.txt')
    const commonDir = await git(['rev-parse', '--git-common-dir'], repoPath)
    await writeFile(join(repoPath, commonDir, 'refs', 'heads', 'broken'), `${'1'.repeat(40)}\n`)

    const result = await removeWorktree(repoPath, detachedPath, false)

    expect(result.preservedBranch).toEqual({
      branchName: `detached-scratch-${sha.slice(0, 7)}`,
      head: sha,
      reason: 'detached-commits'
    })
  })

  it.each(['rebase main', 'pull'])(
    'creates no branch when "git %s" pauses, as the branch holds its commits',
    async (command) => {
      await git(['config', 'pull.rebase', 'true'], repoPath)
      await git(['config', 'branch.feat.remote', '.'], repoPath)
      await git(['config', 'branch.feat.merge', 'refs/heads/main'], repoPath)
      await git(['checkout', '-q', '-b', 'feat'], detachedPath)
      await commitInDetached('feature.txt')
      await writeFile(join(detachedPath, 'seed.txt'), 'feature\n')
      await git(['commit', '-qam', 'feature edit'], detachedPath)
      await writeFile(join(repoPath, 'seed.txt'), 'main\n')
      await git(['commit', '-qam', 'main edit'], repoPath)
      // The first pick applies, the second conflicts, so HEAD is detached beyond main.
      await expect(git(command.split(' '), detachedPath)).rejects.toThrow()
      const before = await localBranches()

      await expect(removeWorktree(repoPath, detachedPath, true)).resolves.toEqual({
        branchDeleted: false,
        branchDeleteOutcome: 'detached'
      })

      expect(await localBranches()).toBe(before)
    }
  )

  it('keeps commits made by hand while a branch is paused mid-rebase', async () => {
    await git(['checkout', '-q', '-b', 'feat'], detachedPath)
    await writeFile(join(detachedPath, 'seed.txt'), 'feature\n')
    await git(['commit', '-qam', 'feature edit'], detachedPath)
    await writeFile(join(repoPath, 'seed.txt'), 'main\n')
    await git(['commit', '-qam', 'main edit'], repoPath)
    await expect(git(['rebase', 'main'], detachedPath)).rejects.toThrow()
    // Committing instead of continuing the rebase leaves it paused with a clean checkout.
    await writeFile(join(detachedPath, 'seed.txt'), 'resolved\n')
    await git(['commit', '-qam', 'resolved'], detachedPath)
    const sha = await commitInDetached('more.txt')

    const result = await removeWorktree(repoPath, detachedPath, false)

    const branchName = `detached-scratch-${sha.slice(0, 7)}`
    expect(result.preservedBranch).toEqual({ branchName, head: sha, reason: 'detached-commits' })
    expect(await git(['rev-parse', `refs/heads/${branchName}`], repoPath)).toBe(sha)
  })

  it('keeps a resolution that the apply backend records as a pick before the next conflict', async () => {
    await git(['checkout', '-q', '-b', 'feat'], detachedPath)
    for (const cwd of [detachedPath, repoPath]) {
      for (const file of ['seed.txt', 'second.txt']) {
        await writeFile(join(cwd, file), cwd === repoPath ? 'main\n' : 'feature\n')
        await git(['add', file], cwd)
        await git(['commit', '-qm', file], cwd)
      }
    }
    await expect(git(['rebase', '--apply', 'main'], detachedPath)).rejects.toThrow()
    await writeFile(join(detachedPath, 'seed.txt'), 'resolved\n')
    await git(['add', 'seed.txt'], detachedPath)
    await expect(
      git(['-c', 'core.editor=true', 'rebase', '--continue'], detachedPath)
    ).rejects.toThrow()
    const sha = await git(['rev-parse', 'HEAD'], detachedPath)
    expect(await git(['show', 'HEAD:seed.txt'], detachedPath)).toBe('resolved')

    await removeWorktree(repoPath, detachedPath, true)

    expect(
      await git(['rev-parse', `refs/heads/detached-scratch-${sha.slice(0, 7)}`], repoPath)
    ).toBe(sha)
  })

  it('creates no branch when rolling back a failed creation', async () => {
    await commitInDetached('work.txt')
    const before = await localBranches()

    await expect(
      removeWorktree(repoPath, detachedPath, true, { forceBranchDelete: true })
    ).resolves.toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'detached'
    })

    expect(await localBranches()).toBe(before)
  })
})
