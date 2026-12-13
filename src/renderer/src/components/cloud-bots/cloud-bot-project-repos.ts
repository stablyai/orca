// New bot → Orca Cloud on a Cloud project with several repositories: which of the project's repos the
// bot may work in besides its own. A Cloud project is an environment with the same id, and repo options
// list each repo's environments, so the project's repos are the options that list it. The bot's own repo
// is always one of them (the anchor, first); the others are opt-in.
import type { PolicyInput } from '../../../../shared/cloud-bots/cloud-bots-policy-wire'
import { MAX_POLICY_REPOS } from '../../../../shared/cloud-bots/cloud-bots-policy-wire'
import type { RepoOption } from './cloud-bot-repo-options'

/** The connector accepts a policy's `repos` (x-orca-cloud-bots-features). */
export const MULTI_REPO_BOTS_FEATURE = 'multi-repo'

function owner(fullName: string): string {
  return (fullName.split('/')[0] ?? '').toLowerCase()
}

function name(fullName: string): string {
  return (fullName.split('/')[1] ?? '').toLowerCase()
}

/**
 * The project's other repos a bot on `anchor` may add: listed by the project, in the anchor's installation
 * and owner (one token covers a task's repos), with a name the anchor doesn't have (each is a folder).
 */
export function projectOtherRepos(
  repos: readonly RepoOption[],
  anchor: RepoOption | null,
  environmentId: string | null
): RepoOption[] {
  if (!anchor || !environmentId) {
    return []
  }
  return repos
    .filter(
      (repo) =>
        repo.githubRepoId !== anchor.githubRepoId &&
        repo.environments.some((env) => env.environmentId === environmentId) &&
        repo.installationId === anchor.installationId &&
        owner(repo.fullName) === owner(anchor.fullName) &&
        name(repo.fullName) !== name(anchor.fullName)
    )
    .slice(0, MAX_POLICY_REPOS - 1)
}

/**
 * The policy's `repos` for the picked extras: the anchor at the bot's base branch first, then each extra
 * at its default branch. Undefined with no extras (a one-repo bot, the shape older connectors know).
 */
export function policyReposFor(
  anchor: PolicyInput['repo'],
  extras: readonly RepoOption[]
): PolicyInput['repos'] {
  if (extras.length === 0) {
    return undefined
  }
  return [
    anchor,
    ...extras.map((repo) => ({
      githubRepoId: repo.githubRepoId,
      fullName: repo.fullName,
      installationId: repo.installationId,
      baseBranch: repo.defaultBranch
    }))
  ]
}
