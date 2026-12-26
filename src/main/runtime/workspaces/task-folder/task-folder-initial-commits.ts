import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { isShowRefNoMatchError } from '../../../../shared/git/refs/git-show-ref-no-match'
import {
  resolveProjectPrimaryMembersForWorktree,
  type ProjectMultiMemberWorktreePlan
} from './project-worktree-companion-members'
import { assertTaskFolderMemberBases, runTaskFolderGit } from './task-folder-git'

type MemberBases = { memberBaseBranches?: Record<string, string>; baseBranch?: string }

async function needsInitialCommit(
  repoPath: string,
  selectedBases: (string | undefined)[]
): Promise<boolean> {
  // Fetching into an unborn repo can leave only FETCH_HEAD or a directly selected commit.
  for (const candidate of ['HEAD', ...selectedBases]) {
    const base = candidate?.trim()
    if (!base || base.startsWith('-') || base.includes('\0')) {
      continue
    }
    try {
      // Inspect a selected tag's target without depending on Git's localized non-commit error.
      const ref = base === 'HEAD' ? 'HEAD^{commit}' : `${base}^{}`
      const oid = await runTaskFolderGit(repoPath, ['rev-parse', '--verify', '--quiet', ref])
      if (
        base === 'HEAD' ||
        (await runTaskFolderGit(repoPath, ['cat-file', '-t', oid])) === 'commit'
      ) {
        return false
      }
    } catch (error) {
      if (!isShowRefNoMatchError(error)) {
        return false
      }
    }
  }
  // An orphan checkout or a clone missing its remote HEAD may still have a usable base.
  const commit = await runTaskFolderGit(repoPath, [
    'rev-list',
    '-1',
    '--branches',
    '--remotes',
    '--tags'
  ])
  return !commit
}

export async function assertTaskFolderInitialCommits(
  plan: ProjectMultiMemberWorktreePlan,
  bases: MemberBases
): Promise<void> {
  const members = plan.companions.filter((member) => member.kind === 'git')
  const names = await mapWithConcurrency(members, 4, async (member) => {
    const override = bases.memberBaseBranches?.[member.memberId]?.trim()
    const selected = override ? [override] : [bases.baseBranch, member.defaultBaseBranch]
    return (await needsInitialCommit(member.sourcePath, selected))
      ? `"${member.displayName}"`
      : null
  })
  const empty = names.filter(Boolean)
  if (empty.length) {
    throw new Error(
      `No local commits in ${empty.join(', ')}. Fetch existing history, make an initial commit, or leave these repositories out of the workspace and retry.`
    )
  }
}

type MemberInputs = Parameters<typeof resolveProjectPrimaryMembersForWorktree>

export async function resolveTaskFolderForCheckout(
  store: MemberInputs[0],
  repo: MemberInputs[1],
  request: MemberInputs[2] & MemberBases
): Promise<ProjectMultiMemberWorktreePlan | null> {
  const plan = resolveProjectPrimaryMembersForWorktree(store, repo, request)
  if (!plan?.companions.length) {
    return null
  }
  await assertTaskFolderInitialCommits(plan, { memberBaseBranches: request.memberBaseBranches })
  await assertTaskFolderMemberBases(plan.companions, request.memberBaseBranches)
  return plan
}
