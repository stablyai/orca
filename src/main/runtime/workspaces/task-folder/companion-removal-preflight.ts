import { lstat, stat } from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import {
  CheckoutIdentityRefusal,
  SUBMODULE_REMOVAL_REFUSAL
} from '../../../../shared/worktree/removal/removal'
import { resolveGitDir } from '../../../git/source-control/resolve-git-dir'
import { hasLinkedWorktreeSubmoduleStore } from '../../../git/worktrees/removal/prunable-worktree-registration-removal'
import { getErrorCode } from '../../../git/worktrees/worktree-operation-options'
import {
  WorktreeStatusRefusal,
  assertRemovableSubmodules
} from '../../../git/worktrees/removal/worktree-removal-preflight'
import { rethrowWslBridgeOfflineRefusal } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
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

export async function assertCompanionMembersCleanForRemoval(args: {
  members: readonly TaskFolderMemberCheckout[]
  anchorCheckoutPath: string
  force?: boolean
  discardSubmoduleWork?: boolean
  /** A phone always forces, but its delete sheet never lists these repositories' changes. */
  checkForcedChanges?: boolean
}): Promise<void> {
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
      // An unchecked repository's refusal says to force; a phone's delete already did.
      if (args.force && args.checkForcedChanges && error instanceof WorktreeStatusRefusal) {
        console.warn(`[worktrees] could not check companion ${member.displayName}`, error)
        unreadableMembers.push(member.displayName)
        continue
      }
      if (
        error instanceof WorktreeStatusRefusal ||
        (error instanceof Error && error.message === SUBMODULE_REMOVAL_REFUSAL)
      ) {
        throw new Error(`${member.displayName}: ${error.message}`, { cause: error })
      }
      throw error
    }
    if (args.force && !args.checkForcedChanges) {
      continue
    }
    if (!(await pathExists(member.checkoutPath))) {
      // A forced delete of a missing checkout loses nothing.
      if (!args.force) {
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
  // Only a phone's delete gets here forced, and the phone has no other force to offer.
  const wayOut = args.force
    ? 'delete the workspace on the computer with `orca worktree rm --force`'
    : 'force-remove the workspace'
  if (dirtyMembers.length > 0) {
    throw new CompanionChangesRefusal(
      `Companion repositories have uncommitted changes: ${dirtyMembers.join(', ')}. Commit or stash changes, or ${wayOut}.`
    )
  }
  if (unreadableMembers.length > 0) {
    throw new CompanionChangesRefusal(
      `Could not verify git status for companion repositories: ${unreadableMembers.join(', ')}. Check repository health or ${wayOut}.`
    )
  }
}
