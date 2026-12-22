import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { isShowRefNoMatchError } from '../../../../shared/git/refs/git-show-ref-no-match'
import {
  resolveProjectPrimaryMembersForWorktree,
  type ProjectMultiMemberWorktreePlan
} from './project-worktree-companion-members'
import { runTaskFolderGit } from './task-folder-git'

async function needsInitialCommit(repoPath: string): Promise<boolean> {
  try {
    await runTaskFolderGit(repoPath, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
    return false
  } catch (error) {
    if (!isShowRefNoMatchError(error)) {
      return false
    }
  }
  // An orphan checkout or a clone missing its remote HEAD may still have a usable base.
  const ref = await runTaskFolderGit(repoPath, [
    'for-each-ref',
    '--count=1',
    '--format=%(refname)',
    'refs/heads',
    'refs/remotes',
    'refs/tags'
  ])
  return !ref
}

export async function assertTaskFolderInitialCommits(
  plan: ProjectMultiMemberWorktreePlan
): Promise<void> {
  const members = plan.companions.filter((member) => member.kind === 'git')
  const names = await mapWithConcurrency(members, 4, async (member) =>
    (await needsInitialCommit(member.sourcePath)) ? `"${member.displayName}"` : null
  )
  const empty = names.filter(Boolean)
  if (empty.length) {
    throw new Error(
      `No commits yet in ${empty.join(', ')}. Make an initial commit in each empty repository or leave it out of this workspace, then retry.`
    )
  }
}

export async function resolveTaskFolderForCheckout(
  ...args: Parameters<typeof resolveProjectPrimaryMembersForWorktree>
): Promise<ProjectMultiMemberWorktreePlan | null> {
  const plan = resolveProjectPrimaryMembersForWorktree(...args)
  if (!plan?.companions.length) {
    return null
  }
  await assertTaskFolderInitialCommits(plan)
  return plan
}
