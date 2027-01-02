import { lstat, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderMemberCheckout } from '#shared/project/task-folder/task-folder-types'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import {
  CheckoutIdentityRefusal,
  SUBMODULE_REMOVAL_REFUSAL
} from '#shared/worktree/removal/removal'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { ensureCheckoutDeletable, readMountPoints } from '../../../filesystem/undeletable-folder'
import { resolveGitDir } from '../../../git/source-control/resolve-git-dir'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import {
  areWorktreePathsEqual,
  isWorktreePathDescendant
} from '../../../git/worktrees/catalog/worktree-path-comparison'
import { hasLinkedWorktreeSubmoduleStore } from '../../../git/worktrees/removal/prunable-worktree-registration-removal'
import { getErrorCode } from '../../../git/worktrees/worktree-operation-options'
import {
  WorktreeStatusRefusal,
  assertRemovableSubmodules
} from '../../../git/worktrees/removal/worktree-removal-preflight'
import { rethrowWslBridgeOfflineRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { isTaskFolderMemberDeleted } from './deleted-task-folder-member'
import { assertTaskFolderMembersOnlineForRemoval } from './task-folder-offline-member-refusal'
import { isTaskFolderGitDirty } from './task-folder-git'

/** Another repository of the workspace holds work this delete may not discard. */
export class CompanionChangesRefusal extends Error {}

async function pathExists(file: string): Promise<boolean> {
  try {
    await lstat(file)
    return true
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return false
    }
    throw error
  }
}

export async function assertCompanionSubmodulesSafe(
  member: TaskFolderMemberCheckout,
  options: { force?: boolean; discardSubmoduleWork?: boolean }
): Promise<void> {
  const discard = options.force && options.discardSubmoduleWork
  const { checkoutPath, sourcePath } = member
  const wslDistro = parseWslUncPath(checkoutPath)?.distro
  const gitOptions = wslDistro ? { wslDistro } : {}
  if (!(await pathExists(checkoutPath))) {
    if (
      !discard &&
      (await pathExists(sourcePath)) &&
      (await hasLinkedWorktreeSubmoduleStore(sourcePath, checkoutPath, gitOptions))
    ) {
      throw new Error(SUBMODULE_REMOVAL_REFUSAL)
    }
    return
  }
  // Cleanup needs a working Git link even when discarding changes.
  const cannotVerify = (cause?: unknown) =>
    new CheckoutIdentityRefusal(
      `Cannot verify companion "${member.displayName}" at ${checkoutPath}. Restore the source repository at ${sourcePath} or repair the checkout’s Git link, then retry deletion.`,
      { cause }
    )
  try {
    const gitDir = await resolveGitDir(checkoutPath, gitOptions)
    if (!(await stat(gitDir)).isDirectory()) {
      throw cannotVerify()
    }
    if (!discard) {
      await assertRemovableSubmodules(checkoutPath, options.force === true, gitOptions)
    }
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      throw cannotVerify(error)
    }
    throw error
  }
}

async function resolveThroughNearestReadableFolder(target: string): Promise<string> {
  const parent = path.dirname(target)
  if (parent === target) {
    return target
  }
  const realParent = await realpath(parent).catch(() => resolveThroughNearestReadableFolder(parent))
  return path.join(realParent, path.basename(target))
}

/** Git deletes a worktree inside an ignored folder of this checkout without a word, forced or not. */
export async function assertNoWorktreeInsideCompanion({
  checkoutPath,
  displayName,
  sourcePath
}: TaskFolderMemberCheckout): Promise<void> {
  const wslDistro = parseWslUncPath(sourcePath)?.distro
  const root = await realpath(checkoutPath)
  const worktrees = await listWorktreesStrict(sourcePath, {
    ...(wslDistro ? { wslDistro } : {}),
    includeCreatePreparations: true
  })
  for (const { path: nested } of worktrees) {
    // Through a link the worktree can lie elsewhere, and then this delete does not touch it.
    const location = await realpath(nested).catch(async (error: unknown) => {
      const code = getErrorCode(error)
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return undefined
      }
      // One that cannot be read still counts by the folder it is in.
      return resolveThroughNearestReadableFolder(nested)
    })
    if (location && isWorktreePathDescendant(location, root)) {
      throw new CheckoutIdentityRefusal(
        `Refusing to delete workspace because ${displayName} contains another registered worktree: ${nested}`
      )
    }
  }
}

/** Call after the archive script, which may make protected folders deletable, and before terminals stop. */
export async function ensureCompanionsDeletable(
  meta: Pick<WorktreeMeta, 'taskFolderRoot' | 'taskFolderMembers'> | undefined,
  anchorCheckoutPath = '',
  options: { mounts?: Promise<string[]>; skipFolders?: boolean } = {}
): Promise<void> {
  if (!meta?.taskFolderRoot || !meta.taskFolderMembers) {
    return
  }
  const mounts = options.mounts ?? readMountPoints()
  for (const { kind, checkoutPath } of meta.taskFolderMembers) {
    if (kind === 'git' && !areWorktreePathsEqual(checkoutPath, anchorCheckoutPath)) {
      // The cleanup keeps a companion that became a link, and says so.
      await ensureCheckoutDeletable(checkoutPath, { ...options, mounts, skipLink: true })
    }
  }
}

export async function assertCompanionMembersCleanForRemoval(request: {
  members: readonly TaskFolderMemberCheckout[]
  anchorCheckoutPath: string
  taskFolderRoot?: string
  worktreeId?: string
  force?: boolean
  discardSubmoduleWork?: boolean
  /** A phone's delete sheet never lists these repositories' changes, so only those stop it: all else goes as if forced. */
  checkForcedChanges?: boolean
}): Promise<void> {
  const args = { ...request, force: request.force || request.checkForcedChanges }
  // Before callers stop terminals: an offline member can't be checked or removed, forced or not.
  assertTaskFolderMembersOnlineForRemoval(args.members)
  const normalizedAnchor = args.anchorCheckoutPath ? path.resolve(args.anchorCheckoutPath) : null
  const dirtyMembers: string[] = []
  const unreadableMembers: string[] = []
  for (const member of args.members) {
    if (
      member.kind !== 'git' ||
      (normalizedAnchor !== null && path.resolve(member.checkoutPath) === normalizedAnchor)
    ) {
      continue
    }
    try {
      await assertCompanionSubmodulesSafe(member, args)
    } catch (error) {
      if (
        error instanceof WorktreeStatusRefusal ||
        (error instanceof Error && error.message === SUBMODULE_REMOVAL_REFUSAL)
      ) {
        throw new Error(`${member.displayName}: ${error.message}`, { cause: error })
      }
      throw error
    }
    const present = await pathExists(member.checkoutPath)
    if (present) {
      await assertNoWorktreeInsideCompanion(member)
    }
    if (args.force && !args.checkForcedChanges) {
      continue
    }
    if (!present) {
      // A forced delete of a missing checkout loses nothing.
      if (!args.force && !(await isTaskFolderMemberDeleted(member, args))) {
        unreadableMembers.push(member.displayName)
      }
      continue
    }
    try {
      const dirty = await isTaskFolderGitDirty(member.checkoutPath)
      if (dirty) {
        dirtyMembers.push(member.displayName)
      }
    } catch (error) {
      rethrowWslBridgeOfflineRefusal(error)
      unreadableMembers.push(member.displayName)
    }
  }
  if (dirtyMembers.length > 0) {
    throw new CompanionChangesRefusal(
      `Companion repositories have uncommitted changes: ${dirtyMembers.join(', ')}. Commit or stash changes, or force-remove the workspace.`
    )
  }
  if (unreadableMembers.length > 0) {
    throw new CompanionChangesRefusal(
      `Could not verify git status for companion repositories: ${unreadableMembers.join(', ')}. Check repository health or force-remove the workspace.`
    )
  }
}
