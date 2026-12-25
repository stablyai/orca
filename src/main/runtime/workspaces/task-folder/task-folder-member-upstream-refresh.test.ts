import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { deleteBranchAfterWorktreeRemoval } from '../../../git/worktrees/removal/worktree-branch-removal'
import { addTaskFolderGitMember } from './task-folder-git'

const tempRoots: string[] = []

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Orca Test', '-c', 'user.email=test@orca.local', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  ).trim()
}

function commit(cwd: string, subject: string): string {
  git(cwd, 'commit', '--allow-empty', '-m', subject)
  return git(cwd, 'rev-parse', 'HEAD')
}

/** A clone whose upstream has moved one commit past its checked-out branch. */
async function staleMember(branch = 'main') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-member-upstream-'))
  tempRoots.push(root)
  const origin = path.join(root, 'origin')
  const repoPath = path.join(root, 'member')
  git(root, 'init', '-b', 'main', origin)
  commit(origin, 'root')
  git(origin, 'checkout', '-B', branch)
  const localTip = commit(origin, 'first')
  git(root, 'clone', '--branch', branch, origin, repoPath)
  const remoteTip = commit(origin, 'second')
  const addMember = async (refreshRemoteBase: boolean) => {
    const warnings: string[] = []
    const checkoutPath = path.join(root, 'task')
    const baseRef = await addTaskFolderGitMember({
      repoPath,
      memberDisplayName: 'member',
      branchName: 'feat/task',
      checkoutPath,
      refreshRemoteBase,
      onWarning: (warning) => warnings.push(warning)
    })
    return { baseRef, head: git(checkoutPath, 'rev-parse', 'HEAD'), warnings }
  }
  return { root, origin, repoPath, localTip, remoteTip, addMember }
}

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))
  )
})

describe('task folder member without a named base', () => {
  it('starts from the refreshed upstream and leaves the local branch alone', async () => {
    const { repoPath, localTip, remoteTip, addMember } = await staleMember()

    expect(await addMember(true)).toEqual({ baseRef: undefined, head: remoteTip, warnings: [] })
    expect(git(repoPath, 'rev-parse', 'refs/heads/main')).toBe(localTip)
  })

  it('keeps local commits the upstream does not have', async () => {
    const { repoPath, addMember } = await staleMember()
    const localOnly = commit(repoPath, 'local only')

    expect((await addMember(true)).head).toBe(localOnly)
  })

  it('lets an unused task branch be deleted when the member is not on the default branch', async () => {
    const { root, origin, repoPath, remoteTip, addMember } = await staleMember('develop')
    git(origin, 'checkout', 'main')
    git(repoPath, 'remote', 'set-head', 'origin', 'main')
    expect((await addMember(true)).head).toBe(remoteTip)
    git(repoPath, 'worktree', 'remove', path.join(root, 'task'))

    expect(
      await deleteBranchAfterWorktreeRemoval(repoPath, 'feat/task', remoteTip, {})
    ).toMatchObject({ branchDeleteOutcome: 'deleted' })
  })

  it('starts from HEAD when refresh is off or the remote is gone', async () => {
    const off = await staleMember()
    expect((await off.addMember(false)).head).toBe(off.localTip)

    const offline = await staleMember()
    await fs.rm(offline.origin, { recursive: true, force: true })
    expect(await offline.addMember(true)).toMatchObject({
      head: offline.localTip,
      warnings: [expect.stringContaining('Could not refresh origin/main')]
    })
  })
})
