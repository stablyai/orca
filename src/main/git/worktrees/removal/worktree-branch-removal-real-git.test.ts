// Real Git proves safe branch deletion checks base refs rather than `@{upstream}` containment (#19728).
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeStaleLocalWorktreeRegistration } from '../../../workspaces/removal/local-worktree-removal-recovery'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { deleteBranchAfterWorktreeRemoval, forceDeleteLocalBranch } from './worktree-branch-removal'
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

  it('deletes a squash-merged branch when live HEAD matches verifiedMergedBranch even when git merge proof fails', async () => {
    const { defaultBranch } = await setupBareOrigin('origin-squash.git')
    await git(['config', 'branch.feature.base', `refs/remotes/origin/${defaultBranch}`], repoPath)

    await writeFile(join(worktreePath, 'shared.txt'), 'branch version\n')
    await git(['add', 'shared.txt'], worktreePath)
    await git(['commit', '-qm', 'feature commit'], worktreePath)
    const prHead = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()

    // Simulate a squash commit on main with edits/conflict resolution so Git tree/patch proof cannot prove merge.
    await writeFile(join(repoPath, 'shared.txt'), 'squashed and tweaked on main\n')
    await git(['add', 'shared.txt'], repoPath)
    await git(['commit', '-qm', 'squash PR (#42)'], repoPath)
    await git(['push', '-q', 'origin', defaultBranch], repoPath)

    const result = await removeWorktree(repoPath, worktreePath, false, {
      verifiedMergedBranch: { branchName: 'feature', headOid: prHead }
    })

    expect(result).toEqual({
      branchDeleted: true,
      branchDeleteOutcome: 'deleted'
    })
    expect(await git(['branch', '--list', 'feature'], repoPath)).toBe('')
  })

  it('preserves a squash-merged branch when a new local commit landed after the verified PR head', async () => {
    const { defaultBranch } = await setupBareOrigin('origin-squash-moved.git')
    await git(['config', 'branch.feature.base', `refs/remotes/origin/${defaultBranch}`], repoPath)

    await writeFile(join(worktreePath, 'feature.txt'), 'in PR\n')
    await git(['add', 'feature.txt'], worktreePath)
    await git(['commit', '-qm', 'in PR'], worktreePath)
    const prHead = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()

    await writeFile(join(worktreePath, 'extra.txt'), 'unpushed follow-up\n')
    await git(['add', 'extra.txt'], worktreePath)
    await git(['commit', '-qm', 'post-merge commit'], worktreePath)
    const newHead = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()

    const result = await removeWorktree(repoPath, worktreePath, false, {
      verifiedMergedBranch: { branchName: 'feature', headOid: prHead }
    })

    expect(result).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'preserved',
      preservedBranch: { branchName: 'feature', head: newHead }
    })
    expect((await git(['rev-parse', 'refs/heads/feature'], repoPath)).trim()).toBe(newHead)
  })

  it('preserves a branch when verifiedMergedBranch is absent or names a different branch', async () => {
    await writeFile(join(worktreePath, 'wip.txt'), 'unmerged\n')
    await git(['add', 'wip.txt'], worktreePath)
    await git(['commit', '-qm', 'wip'], worktreePath)
    const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()

    await git(['worktree', 'remove', worktreePath], repoPath)

    const noVerified = await deleteBranchAfterWorktreeRemoval(repoPath, 'feature', head, {})
    expect(noVerified).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'preserved',
      preservedBranch: { branchName: 'feature', head }
    })

    const wrongBranch = await deleteBranchAfterWorktreeRemoval(repoPath, 'feature', head, {
      verifiedMergedBranch: { branchName: 'other-branch', headOid: head }
    })
    expect(wrongBranch).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'preserved',
      preservedBranch: { branchName: 'feature', head }
    })
    expect((await git(['rev-parse', 'refs/heads/feature'], repoPath)).trim()).toBe(head)
  })

  it('never deletes default or protected branches even when passed a matching verifiedMergedBranch OID', async () => {
    const { defaultBranch } = await setupBareOrigin('origin-protected.git')
    // Detach the main worktree so the default branch is not checked out anywhere.
    await git(['checkout', '-q', '--detach', 'HEAD'], repoPath)
    const defaultHead = (await git(['rev-parse', `refs/heads/${defaultBranch}`], repoPath)).trim()
    const assertProtected = async (branchName: string): Promise<void> => {
      const result = await deleteBranchAfterWorktreeRemoval(repoPath, branchName, defaultHead, {
        verifiedMergedBranch: { branchName, headOid: defaultHead }
      })
      expect(result).toEqual({
        branchDeleted: false,
        branchDeleteOutcome: 'preserved',
        preservedBranch: { branchName, reason: 'protected' }
      })
      expect((await git(['rev-parse', `refs/heads/${branchName}`], repoPath)).trim()).toBe(
        defaultHead
      )
    }

    await assertProtected(defaultBranch)

    // init.defaultBranch must be protected even when main/master also exists.
    await git(['branch', 'develop', defaultHead], repoPath)
    await git(['config', 'init.defaultBranch', 'develop'], repoPath)
    await assertProtected('develop')

    // Slash-named remote HEAD (`my/fork/HEAD -> my/fork/trunk`) must also protect `trunk`.
    await git(['branch', 'trunk', defaultHead], repoPath)
    await git(['update-ref', 'refs/remotes/my/fork/trunk', defaultHead], repoPath)
    await git(['symbolic-ref', 'refs/remotes/my/fork/HEAD', 'refs/remotes/my/fork/trunk'], repoPath)
    await assertProtected('trunk')
  })

  it('keeps the default branch when the removed worktree has it checked out', async () => {
    const { defaultBranch } = await setupBareOrigin('origin-default-checkout.git')
    await git(['checkout', '-q', '-b', 'develop'], repoPath)
    // An agent landed its work from inside the worktree, so the checkout moved to the default branch.
    await writeFile(join(worktreePath, 'feature.txt'), 'landed\n')
    await git(['add', 'feature.txt'], worktreePath)
    await git(['commit', '-qm', 'landed work'], worktreePath)
    await git(['checkout', '-q', defaultBranch], worktreePath)
    await git(['merge', '-q', '--ff-only', 'feature'], worktreePath)
    await git(['push', '-q', 'origin', defaultBranch], worktreePath)
    const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()

    const result = await removeWorktree(repoPath, worktreePath, false, { deleteBranch: true })

    expect(
      (await git(['branch', '--list', '--format=%(objectname)', defaultBranch], repoPath)).trim()
    ).toBe(head)
    expect(result).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'preserved',
      preservedBranch: { branchName: defaultBranch, reason: 'protected' }
    })
  })

  it('does not offer a second delete of the configured default after a checkout disappears', async () => {
    await git(['config', 'init.defaultBranch', 'feature'], repoPath)
    const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()
    await removeTree(worktreePath)
    const result = await removeStaleLocalWorktreeRegistration({
      canonicalWorktreePath: worktreePath,
      repoPath,
      localWorktreeGitOptions: {},
      registeredWorktree: { branch: 'refs/heads/feature', head },
      deleteBranch: true
    })
    expect(result).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'preserved',
      preservedBranch: { branchName: 'feature', reason: 'protected' }
    })
  })
  it('keeps HEAD in a bare project after removing its checkout', async () => {
    const { originPath } = await setupBareOrigin('bare.git')
    await git(['push', '-q', 'origin', 'HEAD:refs/heads/product'], repoPath)
    await git(['symbolic-ref', 'HEAD', 'refs/heads/product'], originPath)
    const checkout = join(workspaceRoot, 'product')
    await git(['worktree', 'add', '-q', checkout, 'product'], originPath)
    const head = (await git(['rev-parse', 'HEAD'], checkout)).trim()
    const result = await removeWorktree(originPath, checkout, false, {
      deleteBranch: true,
      verifiedMergedBranch: { branchName: 'product', headOid: head }
    })
    expect(result).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'preserved',
      preservedBranch: { branchName: 'product', reason: 'protected' }
    })
    expect((await git(['rev-parse', 'HEAD'], originPath)).trim()).toBe(head)
  })
})
