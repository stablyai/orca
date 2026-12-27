import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { errorMessage } from '#shared/errors/error-message'
import { canCheckoutExistingLocalBranch } from '../../../workspaces/creation/worktree-create-branch'
import type { ProjectMultiMemberWorktreePlan } from './project-worktree-companion-members'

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
      const options =
        member === plan.anchor
          ? anchorOptions
          : { wslDistro: parseWslUncPath(member.sourcePath)?.distro }
      if (!(await canCheckoutExistingLocalBranch(member.sourcePath, name, name, options, true))) {
        throw new Error('Local branch not found.')
      }
      member.existingBranch = name
    } catch (error) {
      throw new Error(
        `Cannot open branch "${name}" in "${member.displayName}": ${errorMessage(error)}`,
        { cause: error }
      )
    }
  })
}
