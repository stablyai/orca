import fs from 'node:fs/promises'
import path from 'node:path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { resolveExpectedBranchOid } from '../../../git/worktrees/creation/worktree-add-missing-registration'
import { findRegisteredWorktreeAtPath } from '../../../git/worktrees/creation/worktree-registered-at-path'
import { forceDeleteLocalBranch } from '../../../git/worktrees/removal/worktree-branch-removal'
import { normalizeLocalBranchRef } from '../../../git/worktrees/worktree-operation-options'
import { runTaskFolderGit } from './task-folder-git'
import { removeSymlinkOrJunction } from './task-folder-symlink'

export type GitRollback = {
  kind: 'git'
  sourcePath: string
  checkoutPath: string
  createdBranch: string
  base?: string
  failedAddCode?: string
}

export type TaskFolderRollbackItem =
  | GitRollback
  | { kind: 'folder' | 'directory'; checkoutPath: string }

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
  if (!oid) {
    return
  }
  const registered = await findRegisteredWorktreeAtPath(sourcePath, checkoutPath, options)
  if (registered) {
    if (registered.head !== oid || normalizeLocalBranchRef(registered.branch) !== createdBranch) {
      return
    }
    // Hooks may have left valuable files even if their checkout failed.
    if (
      await runTaskFolderGit(checkoutPath, [
        'status',
        '--porcelain',
        '--untracked-files=normal',
        '--ignored',
        '--ignore-submodules=none'
      ])
    ) {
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
