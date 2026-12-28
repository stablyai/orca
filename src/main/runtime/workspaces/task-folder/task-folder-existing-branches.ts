import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { errorMessage } from '#shared/errors/error-message'
import { findRegisteredWorktreeAtPath } from '../../../git/worktrees/creation/worktree-registered-at-path'
import { isWorktreePathMissing } from '../../../workspaces/removal/worktree-removal-safety'
import { probeLocalExactCommitRef } from '../../../git/worktrees/creation/worktree-base-ref-probe'
import { getAvailableLocalBranchHead } from '../../../workspaces/creation/worktree-create-branch'
import type {
  ProjectMultiMemberWorktreePlan,
  ResolvedWorktreeMember
} from './project-worktree-companion-members'

function memberGitOptions(
  plan: ProjectMultiMemberWorktreePlan,
  member: ResolvedWorktreeMember,
  anchorOptions?: { wslDistro?: string }
) {
  return member === plan.anchor
    ? anchorOptions
    : { wslDistro: parseWslUncPath(member.sourcePath)?.distro }
}

/** A failed checkout can leave a Git registration, a commit on a reused branch, or both. */
export async function memberBranchRollbackError(
  plan: ProjectMultiMemberWorktreePlan,
  cause: unknown,
  paths: {
    taskRootPath?: string
    anchorCheckoutPath?: string
    anchorOptions?: { wslDistro?: string }
  } = {}
): Promise<Error | undefined> {
  const affected: string[] = []
  let checkoutLeft = false
  for (const member of [plan.anchor, ...plan.companions]) {
    const branch = member.existingBranch
    if (!branch) {
      continue
    }
    const options = memberGitOptions(plan, member, paths.anchorOptions)
    const checkoutPath = member === plan.anchor ? paths.anchorCheckoutPath : branch.checkoutPath
    if (
      checkoutPath &&
      (!(await isWorktreePathMissing(checkoutPath)) ||
        (await findRegisteredWorktreeAtPath(member.sourcePath, checkoutPath, options ?? {}).catch(
          () => true
        )))
    ) {
      checkoutLeft = true
      affected.push(
        `The checkout or Git registration for "${branch.name}" may remain at "${checkoutPath}"`
      )
    }
    const current = await probeLocalExactCommitRef(
      member.sourcePath,
      `refs/heads/${branch.name}`,
      options
    )
    if (current.status !== 'present' || current.oid !== branch.head) {
      const state = current.status === 'present' ? 'moved' : 'could not be verified'
      affected.push(`"${branch.name}" in "${member.displayName}" ${state}`)
    }
  }
  if (!checkoutLeft && paths.taskRootPath && !(await isWorktreePathMissing(paths.taskRootPath))) {
    affected.push(`Check the remaining project folder at "${paths.taskRootPath}"`)
  }
  if (affected.length) {
    return new Error(
      `${errorMessage(cause)}\nCheck existing branches before retrying. ${affected.join('. ')}.`,
      { cause }
    )
  }
  return undefined
}

/** Validate all selected members before creating a directory or running a checkout hook. */
export async function planExistingMemberBranches(
  plan: ProjectMultiMemberWorktreePlan | null,
  branches: Record<string, string>,
  anchorOptions?: { wslDistro?: string }
): Promise<void> {
  if (!plan) {
    throw new Error('Existing member branches require a local Multi-Repo Project.')
  }
  const members = [plan.anchor, ...plan.companions].filter((member) => member.kind === 'git')
  if (
    !members.length ||
    members.length !== Object.keys(branches).length ||
    members.some((member) => !Object.hasOwn(branches, member.memberId))
  ) {
    throw new Error(
      'The repository selection changed. Specify one existing branch for each selected repository.'
    )
  }
  await mapWithConcurrency(members, 2, async (member) => {
    const name = branches[member.memberId]
    try {
      const options = memberGitOptions(plan, member, anchorOptions)
      const head = await getAvailableLocalBranchHead(member.sourcePath, name, name, options, true)
      if (!head) {
        throw new Error('Local branch not found.')
      }
      member.existingBranch = { name, head }
    } catch (error) {
      throw new Error(
        `Cannot open branch "${name}" in "${member.displayName}": ${errorMessage(error)}`,
        { cause: error }
      )
    }
  })
}
