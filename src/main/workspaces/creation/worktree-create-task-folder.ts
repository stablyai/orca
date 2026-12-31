import { rmdir } from 'node:fs/promises'
import type { LocalGitExecOptions } from '../../git/refs/resolution/repo-default-base-ref'
import { removeWorktree } from '../../git/worktrees/removal/worktree-removal'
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
  await removeWorktree(anchor.repoPath, anchor.checkoutPath, true, {
    ...anchor.gitOptions,
    deleteBranch: !anchor.checkoutExistingBranch,
    forceBranchDelete: !anchor.checkoutExistingBranch
  }).catch(() => undefined)
}
