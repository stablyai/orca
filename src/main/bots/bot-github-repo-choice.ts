// The repositories an owner chose for a bot, each checked against what Orca Cloud says the bot reaches.
import {
  GITHUB_REPO_FULL_NAME_PATTERN,
  gitHubRepoOf,
  parseGitHubRepoNames,
  type BotGitHubRepo
} from '../../shared/bots/bot-github-repos'
import {
  ConnectorRefNotFoundError,
  type ConnectorRefResolver
} from '../connector-cloud/connector-ref-resolution'

/**
 * Each name with GitHub's id where the cloud names it, so a rename keeps matching. One the cloud says the
 * bot can't reach is refused; without the cloud (signed out, an older cloud, no answer) the name alone is kept.
 */
export async function gitHubReposForBot(
  botId: string,
  names: readonly string[],
  resolve: ConnectorRefResolver | null
): Promise<BotGitHubRepo[]> {
  return await Promise.all(
    parseGitHubRepoNames(names).map(async (fullName): Promise<BotGitHubRepo> => {
      if (!resolve) {
        return { fullName }
      }
      try {
        const found = await resolve(botId, 'github', 'place', fullName)
        const repoId = gitHubRepoOf(found.ref)?.repoId
        const named = gitHubRepoOf(found.label)?.fullName
        return {
          fullName: named && GITHUB_REPO_FULL_NAME_PATTERN.test(named) ? named : fullName,
          ...(repoId ? { repoId } : {})
        }
      } catch (error) {
        if (error instanceof ConnectorRefNotFoundError) {
          throw error
        }
        return { fullName }
      }
    })
  )
}
