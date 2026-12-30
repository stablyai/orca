import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-path-blocked-distro'
import { mayWorktreeWorkStartDistro } from '../../git/worktrees/catalog/worktree-list-from-records'
import { assertWorktreeCleanForRemoval } from '../../git/worktrees/removal/worktree-removal-preflight'
import { readRegisteredWorktreeForRemoval } from './registered-worktree-removal-reads'
import { findRegisteredDeletableWorktree } from './worktree-removal-safety'
import { CLIENT_REMOVAL_HOME } from './worktree-removal-home-guard'

export async function guardedGitPreflight(
  repoPath: string,
  worktreePath: string,
  expectedHead?: string,
  wslDistro?: string
) {
  const read = async () => {
    for (const path of [repoPath, worktreePath]) {
      if (await blockedWslDistroForPath(path, wslDistro, { fresh: true })) {
        throw new Error('ownership_unverifiable')
      }
    }
    if (await mayWorktreeWorkStartDistro(repoPath, wslDistro)) {
      throw new Error('ownership_unverifiable')
    }
    const reads = await readRegisteredWorktreeForRemoval({
      repoPath,
      worktreePath,
      force: false,
      discardSubmoduleWork: false,
      localOptions: { wslDistro },
      hasLocalOptions: !!wslDistro
    })
    const row = findRegisteredDeletableWorktree(
      repoPath,
      worktreePath,
      reads.worktrees,
      CLIENT_REMOVAL_HOME
    )
    if (row?.locked) {
      throw new Error('git_locked')
    }
    if (!row || !row.head) {
      throw new Error('ownership_unverifiable')
    }
    if (expectedHead && row.head !== expectedHead.toLowerCase()) {
      throw new Error('head_mismatch')
    }
    const marker = reads.guard()
    if (!marker.gitdir) {
      throw new Error('ownership_unverifiable')
    }
    return { row, marker }
  }
  const initial = await read()
  const verify = async () => {
    const current = await read()
    if (current.row.head !== initial.row.head || current.row.branch !== initial.row.branch) {
      throw new Error('head_mismatch')
    }
    if (current.marker.gitdir !== initial.marker.gitdir) {
      throw new Error('ownership_unverifiable')
    }
    await assertWorktreeCleanForRemoval(worktreePath, false, { readOnly: true, wslDistro })
    await initial.marker.verify()
  }
  await verify()
  return verify
}
