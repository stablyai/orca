import { rmdir } from 'node:fs/promises'
import type { LocalGitExecOptions } from '../../git/refs/resolution/repo-default-base-ref'
import { findRegisteredWorktreeAtPath } from '../../git/worktrees/creation/worktree-registered-at-path'
import { removeWorktree } from '../../git/worktrees/removal/worktree-removal'
import { normalizeLocalBranchRef } from '../../git/worktrees/worktree-operation-options'
import {
  cleanupCompanionMembersForWorktree,
  materializeCompanionMembersForWorktree
} from '../../runtime/workspaces/task-folder/project-worktree-companion-members'

export type MaterializedTaskFolder = Awaited<
  ReturnType<typeof materializeCompanionMembersForWorktree>
>

/** The just-created checkout a Task Folder is built around. */
type AnchorCheckout = {
  repoPath: string
  checkoutPath: string
  branchName: string
  checkoutExistingBranch: boolean
  gitOptions: LocalGitExecOptions
}

/** Adds the companion checkouts beside the anchor; a failure takes the anchor down too. */
export async function materializeTaskFolderAroundAnchor(
  anchor: AnchorCheckout,
  members: Omit<Parameters<typeof materializeCompanionMembersForWorktree>[0], 'anchorCheckoutPath'>
): Promise<MaterializedTaskFolder> {
  try {
    return await materializeCompanionMembersForWorktree({
      ...members,
      anchorCheckoutPath: anchor.checkoutPath
    })
  } catch (error) {
    await removeAnchorCheckout(anchor)
    await rmdir(members.taskRootPath).catch(() => undefined)
    throw error
  }
}

export async function rollBackMaterializedTaskFolder(
  anchor: AnchorCheckout,
  { taskFolderRoot, members }: MaterializedTaskFolder
): Promise<void> {
  await removeAnchorCheckout(anchor)
  await cleanupCompanionMembersForWorktree({
    taskFolderRoot,
    members,
    anchorCheckoutPath: anchor.checkoutPath,
    force: true,
    forceBranchDelete: !anchor.checkoutExistingBranch,
    deleteBranch: !anchor.checkoutExistingBranch
  }).catch(() => undefined)
}

async function removeAnchorCheckout(anchor: AnchorCheckout): Promise<void> {
  const { repoPath, checkoutPath, gitOptions } = anchor
  const createdBranch = !anchor.checkoutExistingBranch
  // Undefined when unread, so the removal lists again; null would tell it that nothing is there.
  const registered = await findRegisteredWorktreeAtPath(repoPath, checkoutPath, gitOptions).catch(
    () => undefined
  )
  const checkedOut = normalizeLocalBranchRef(registered?.branch ?? '').normalize('NFC')
  await removeWorktree(repoPath, checkoutPath, true, {
    ...gitOptions,
    knownRemovedWorktree: registered,
    // A hook can have switched the folder to a branch that was there before.
    deleteBranch: createdBranch && checkedOut === anchor.branchName.normalize('NFC'),
    forceBranchDelete: createdBranch
  }).catch(() => undefined)
}
