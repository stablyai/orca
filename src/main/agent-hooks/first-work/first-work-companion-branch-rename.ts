import path from 'node:path'
import type { TaskFolderMemberCheckout } from '../../../shared/project/task-folder/task-folder-types'
import { withCheckoutLock } from '../../git/worktrees/checkout/branch-switch'
import {
  assertRealTaskFolderRoot,
  patchRealManifestFile
} from '../../runtime/workspaces/task-folder/task-folder-symlink'
import type {
  FirstWorkBranchRenameDeps,
  FirstWorkTaskFolder
} from './first-work-branch-rename-deps'
import type { FirstWorkAttempt } from './first-work-rename-attempts'
import { renameCheckedOutBranch } from './first-work-rename-recheck'
import { reportingVerdictBuilders } from './first-work-rename-verdicts'

/** Task Folder Git companions Orca created on the anchor's generated branch. */
export function companionsOnBranch(
  taskFolder: FirstWorkTaskFolder | undefined,
  branch: string
): TaskFolderMemberCheckout[] {
  return (taskFolder?.members ?? []).filter(
    (member) =>
      member.kind === 'git' && member.branchCreatedByOrca === true && member.branch === branch
  )
}

/** Gives companions the anchor's new branch name; one that switched or was published keeps its own. */
export async function renameCompanionBranches(
  worktreeId: string,
  anchorPath: string,
  taskFolder: FirstWorkTaskFolder,
  companions: readonly TaskFolderMemberCheckout[],
  currentBranch: string,
  newBranch: string,
  deps: FirstWorkBranchRenameDeps,
  attempt: FirstWorkAttempt
): Promise<void> {
  const renamed = new Set([anchorPath])
  const renamedRepoIds = new Set<string>()
  await Promise.all(
    companions.map((member) =>
      withCheckoutLock(member.checkoutPath, async () => {
        let keptBecause: unknown
        try {
          const blocked = await renameCheckedOutBranch(
            worktreeId,
            member.checkoutPath,
            currentBranch,
            newBranch,
            deps,
            attempt,
            reportingVerdictBuilders((_label, log) => {
              keptBecause = log
            })
          )
          if (!blocked) {
            renamed.add(member.checkoutPath)
            if (member.repoId) {
              renamedRepoIds.add(member.repoId)
            }
            return
          }
        } catch (error) {
          keptBecause = error
        }
        console.info(
          `[auto-branch-rename] companion ${member.displayName} kept branch "${currentBranch}":`,
          keptBecause
        )
      })
    )
  )
  await recordTaskFolderBranch(worktreeId, taskFolder, renamed, newBranch, deps)
  // Each companion lives in its own source repo, whose worktree scan cache would otherwise show the old branch.
  for (const repoId of renamedRepoIds) {
    deps.onRenamed(repoId)
  }
}

async function recordTaskFolderBranch(
  worktreeId: string,
  taskFolder: FirstWorkTaskFolder,
  renamed: ReadonlySet<string>,
  newBranch: string,
  deps: FirstWorkBranchRenameDeps
): Promise<void> {
  // Companion cleanup deletes only the recorded branch, so the record must follow the rename.
  const members = taskFolder.members.map((member) =>
    renamed.has(member.checkoutPath) ? { ...member, branch: newBranch } : member
  )
  deps.setTaskFolderMembers(worktreeId, members)
  try {
    const identity = await assertRealTaskFolderRoot(taskFolder.root)
    if (identity) {
      await patchRealManifestFile(identity, path.join(taskFolder.root, '.orca-task-folder.json'), {
        branchName: newBranch,
        members
      })
    }
  } catch (error) {
    console.warn('[auto-branch-rename] task folder record kept the old branch:', error)
  }
}
