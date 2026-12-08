// Real Git proves safe branch deletion checks base refs rather than `@{upstream}` containment (#19728).
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { forceDeleteLocalBranch } from './worktree-branch-removal'
import { deleteBranchOfUnregisteredWorktree, removeWorktree } from './worktree-removal'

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

async function setupBareOrigin(
  name: string
): Promise<{ originPath: string; defaultBranch: string }> {
  const originPath = join(scratchDir, name)
  await git(['init', '-q', '--bare', originPath], scratchDir)
  const defaultBranch = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], repoPath)).trim()
  await git(['remote', 'add', 'origin', originPath], repoPath)
  await git(['push', '-q', '-u', 'origin', defaultBranch], repoPath)
  await git(
    ['symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${defaultBranch}`],
    repoPath
  )
  return { originPath, defaultBranch }
}

beforeEach(async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-branch-removal-')))
  repoPath = join(scratchDir, 'repo')
  workspaceRoot = join(scratchDir, 'workspaces')
  worktreePath = join(workspaceRoot, 'repo', 'feature')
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
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
})

afterEach(async () => {
  await removeTree(scratchDir)
})

describe('worktree branch deletion merge proof against the real Git binary', () => {
  it('preserves a branch pushed to its own upstream when it is not merged into the base ref', async () => {
    const { defaultBranch } = await setupBareOrigin('origin.git')
    await git(['config', 'branch.feature.base', `refs/remotes/origin/${defaultBranch}`], repoPath)

    await writeFile(join(worktreePath, 'unmerged.txt'), 'pushed to upstream only\n')
    await git(['add', 'unmerged.txt'], worktreePath)
    await git(['commit', '-qm', 'unmerged work'], worktreePath)
    await git(['push', '-q', '-u', 'origin', 'feature'], worktreePath)
    const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()

    // `git branch -d` would accept `@{upstream}` containment; Orca must prove merge into base first.
    const result = await removeWorktree(repoPath, worktreePath, false)

    expect(result).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'preserved',
      preservedBranch: { branchName: 'feature', head }
    })
    expect((await git(['rev-parse', 'refs/heads/feature'], repoPath)).trim()).toBe(head)
  })

  it('preserves a branch whose recorded base is its own same-name remote ref when not merged into default base', async () => {
    await setupBareOrigin('origin-same-name.git')

    await writeFile(join(worktreePath, 'wip.txt'), 'same-name remote base\n')
    await git(['add', 'wip.txt'], worktreePath)
    await git(['commit', '-qm', 'wip'], worktreePath)
    await git(['push', '-q', '-u', 'origin', 'feature'], worktreePath)
    await git(['config', 'branch.feature.base', 'refs/remotes/origin/feature'], repoPath)
    const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()

    const result = await removeWorktree(repoPath, worktreePath, false)

    expect(result).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'preserved',
      preservedBranch: { branchName: 'feature', head }
    })
    expect((await git(['rev-parse', 'refs/heads/feature'], repoPath)).trim()).toBe(head)
  })

  it('preserves a branch whose recorded base is its own upstream on a slash-named remote or after rename', async () => {
    await setupBareOrigin('origin-slash-remote.git')
    const forkPath = join(scratchDir, 'fork.git')
    await git(['init', '-q', '--bare', forkPath], scratchDir)
    await git(['remote', 'add', 'my/fork', forkPath], repoPath)

    await writeFile(join(worktreePath, 'fork.txt'), 'slash remote upstream\n')
    await git(['add', 'fork.txt'], worktreePath)
    await git(['commit', '-qm', 'fork wip'], worktreePath)
    await git(['push', '-q', '-u', 'my/fork', 'feature:renamed-upstream'], worktreePath)
    await git(['config', 'branch.feature.base', 'refs/remotes/my/fork/renamed-upstream'], repoPath)
    const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()

    const result = await removeWorktree(repoPath, worktreePath, false)

    expect(result).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'preserved',
      preservedBranch: { branchName: 'feature', head }
    })
    expect((await git(['rev-parse', 'refs/heads/feature'], repoPath)).trim()).toBe(head)
  })

  it('deletes a branch merged into origin base even when local HEAD is behind', async () => {
    const { originPath, defaultBranch } = await setupBareOrigin('origin-merged.git')
    const peerPath = join(scratchDir, 'peer')
    await git(['config', 'branch.feature.base', `refs/remotes/origin/${defaultBranch}`], repoPath)

    await writeFile(join(worktreePath, 'merged.txt'), 'merged on remote\n')
    await git(['add', 'merged.txt'], worktreePath)
    await git(['commit', '-qm', 'feature work'], worktreePath)
    await git(['push', '-q', '-u', 'origin', 'feature'], worktreePath)

    // Merge feature into origin/<defaultBranch> from another clone so local repoPath HEAD stays behind.
    await git(['clone', '-q', originPath, peerPath], scratchDir)
    await git(['config', 'user.email', 'removal@example.invalid'], peerPath)
    await git(['config', 'user.name', 'Worktree Removal'], peerPath)
    await git(['checkout', '-q', defaultBranch], peerPath)
    await git(['merge', '-q', '--no-ff', '-m', 'merge feature', 'origin/feature'], peerPath)
    await git(['push', '-q', 'origin', defaultBranch], peerPath)

    const result = await removeWorktree(repoPath, worktreePath, false)

    expect(result).toEqual({
      branchDeleted: true,
      branchDeleteOutcome: 'deleted'
    })
    expect(await git(['branch', '--list', 'feature'], repoPath)).toBe('')
  })

  it('reports skipped when deleteBranch is false and checked-out when reserved by another worktree', async () => {
    const head = (await git(['rev-parse', 'refs/heads/feature'], repoPath)).trim()
    const skipped = await removeWorktree(repoPath, worktreePath, false, { deleteBranch: false })
    expect(skipped).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'skipped'
    })
    expect((await git(['rev-parse', 'refs/heads/feature'], repoPath)).trim()).toBe(head)

    // Re-check out the branch in another worktree; unregistered branch cleanup must report checked-out without preservedBranch.
    const otherWorktree = join(workspaceRoot, 'repo', 'feature-other')
    await git(['worktree', 'add', '-q', otherWorktree, 'feature'], repoPath)
    const checkedOut = await deleteBranchOfUnregisteredWorktree(
      repoPath,
      worktreePath,
      { name: 'feature', head },
      {}
    )
    expect(checkedOut).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'checked-out'
    })
    expect((await git(['rev-parse', 'refs/heads/feature'], repoPath)).trim()).toBe(head)
  })

  it('never dereferences a symref to delete its target branch during forceDeleteLocalBranch', async () => {
    const head = (await git(['rev-parse', 'HEAD'], repoPath)).trim()
    await git(['branch', 'target-branch', head], repoPath)
    await git(['symbolic-ref', 'refs/heads/alias-branch', 'refs/heads/target-branch'], repoPath)

    await forceDeleteLocalBranch(repoPath, 'alias-branch', head)

    expect(await git(['branch', '--list', 'alias-branch'], repoPath)).toBe('')
    expect((await git(['rev-parse', 'refs/heads/target-branch'], repoPath)).trim()).toBe(head)
  })

  // Older clients classify these exact refusal bytes; the branch must survive each refusal.
  it('refuses to force-delete a branch checked out in another worktree', async () => {
    const head = (await git(['rev-parse', 'refs/heads/feature'], repoPath)).trim()

    await expect(forceDeleteLocalBranch(repoPath, 'feature', head)).rejects.toHaveProperty(
      'message',
      'Local branch "feature" is checked out in another worktree.'
    )
    expect((await git(['rev-parse', '--verify', 'refs/heads/feature'], repoPath)).trim()).toBe(head)
  })

  it('refuses to force-delete a branch that moved past its preserved commit', async () => {
    const preservedHead = (await git(['rev-parse', 'HEAD'], repoPath)).trim()
    await git(['branch', 'moved'], repoPath)
    await git(['commit', '--allow-empty', '-qm', 'later'], repoPath)
    await git(['branch', '-f', 'moved', 'HEAD'], repoPath)
    const movedHead = (await git(['rev-parse', 'HEAD'], repoPath)).trim()

    await expect(forceDeleteLocalBranch(repoPath, 'moved', preservedHead)).rejects.toThrow(
      new Error(
        'Local branch "moved" changed after the workspace was deleted. Review it before deleting it.'
      )
    )
    expect((await git(['rev-parse', '--verify', 'refs/heads/moved'], repoPath)).trim()).toBe(
      movedHead
    )
  })
})
