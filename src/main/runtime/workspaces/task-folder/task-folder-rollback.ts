import fs from 'node:fs/promises'
import path from 'node:path'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { readCheckoutMarkerIdentity } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { resolveExpectedBranchOid } from '../../../git/worktrees/creation/worktree-add-missing-registration'
import { findRegisteredWorktreeAtPath } from '../../../git/worktrees/creation/worktree-registered-at-path'
import { forceDeleteLocalBranch } from '../../../git/worktrees/removal/worktree-branch-removal'
import { normalizeLocalBranchRef } from '../../../git/worktrees/worktree-operation-options'
import { removeWorktree } from '../../../git/worktrees/removal/worktree-removal'
import type { LocalGitExecOptions } from '../../../git/refs/resolution/repo-default-base-ref'
import { isTaskFolderGitDirty, runTaskFolderGit } from './task-folder-git'
import { rollbackNestedLinks, type NestedCompanionLink } from './link-nested-companion'
import { removeSymlinkOrJunction } from './task-folder-symlink'

export type GitRollback = {
  kind: 'git'
  sourcePath: string
  checkoutPath: string
  createdBranch: string
  base?: string
  failedAddCode?: string
  checkedOut?: string
}

export type TaskFolderRollbackItem =
  | GitRollback
  | { kind: 'directory'; checkoutPath: string }
  | { kind: 'folder'; checkoutPath: string; sourcePath: string; dev: number; ino: number }

export async function rollbackTaskAnchor(
  repoPath: string,
  anchor: Pick<GitWorktreeInfo, 'path' | 'branch' | 'head'>,
  deleteBranch: boolean,
  options: LocalGitExecOptions,
  expectedMarker: string | undefined,
  nestedLinks: readonly NestedCompanionLink[] = []
): Promise<void> {
  const checkoutPath = anchor.path
  const isOriginal = async () => {
    if (
      !expectedMarker ||
      (await readCheckoutMarkerIdentity(checkoutPath, options)) !== expectedMarker
    ) {
      return false
    }
    const registered = await findRegisteredWorktreeAtPath(repoPath, checkoutPath, options)
    return (
      registered &&
      registered.head === anchor.head &&
      normalizeLocalBranchRef(registered.branch) === normalizeLocalBranchRef(anchor.branch)
    )
  }
  if (!(await isOriginal())) {
    return
  }
  await rollbackNestedLinks(nestedLinks)
  await removeWorktree(repoPath, checkoutPath, false, {
    ...options,
    deleteBranch,
    expectedMarker,
    knownRemovedWorktree: anchor,
    beforeCheckoutDelete: async () => {
      if (!(await isOriginal()) || (await isTaskFolderGitDirty(checkoutPath, true))) {
        throw new Error('Preserving changed task anchor during rollback')
      }
    }
  })
}

async function rollbackGitMember(item: GitRollback): Promise<void> {
  const { sourcePath, checkoutPath, createdBranch, base } = item
  const wslDistro = parseWslUncPath(sourcePath)?.distro
  const options = wslDistro ? { wslDistro } : {}
  const oid = await resolveExpectedBranchOid(
    sourcePath,
    `refs/heads/${createdBranch}`,
    base,
    undefined,
    options
  )
  if (!oid || (item.checkedOut && !oid.startsWith(item.checkedOut))) {
    return
  }
  const registered = await findRegisteredWorktreeAtPath(sourcePath, checkoutPath, options)
  if (registered) {
    if (registered.head !== oid || normalizeLocalBranchRef(registered.branch) !== createdBranch) {
      return
    }
    // Hooks may have left valuable files even if their checkout failed.
    if (await isTaskFolderGitDirty(checkoutPath, true)) {
      return
    }
    await runTaskFolderGit(sourcePath, ['worktree', 'remove', '--', checkoutPath])
  } else if (item.failedAddCode !== '128') {
    return
  }
  await forceDeleteLocalBranch(sourcePath, createdBranch, oid, undefined, options)
}

export async function rollbackTaskFolderItems(
  items: readonly TaskFolderRollbackItem[],
  taskRootPath?: string
): Promise<void> {
  const normalizedRoot = taskRootPath ? path.resolve(taskRootPath) : null
  for (const item of items.toReversed()) {
    try {
      if (item.kind === 'git') {
        await rollbackGitMember(item)
      } else if (item.kind === 'directory') {
        await fs.rmdir(item.checkoutPath)
      } else {
        const stat = await fs.lstat(item.checkoutPath)
        if (
          !stat.isSymbolicLink() ||
          stat.dev !== item.dev ||
          stat.ino !== item.ino ||
          path.resolve(await fs.readlink(item.checkoutPath)) !== path.resolve(item.sourcePath)
        ) {
          continue
        }
        await removeSymlinkOrJunction(item.checkoutPath)
      }
      if (normalizedRoot) {
        let dir = path.dirname(path.resolve(item.checkoutPath))
        while (dir !== normalizedRoot && dir.startsWith(`${normalizedRoot}${path.sep}`)) {
          await fs.rmdir(dir).catch(() => undefined)
          dir = path.dirname(dir)
        }
      }
    } catch {
      // Best-effort rollback for partial failures.
    }
  }
}
