// The repositories an owner chose for a bot, each checked against what Orca Cloud says the bot reaches.
import {
  GITHUB_REPO_FULL_NAME_PATTERN,
  gitHubRepoOf,
  parseGitHubRepoNames,
  type BotGitHubRepo
} from '../../../shared/bots/connectors/bot-github-repos'
import {
  ConnectorRefNotFoundError,
  type ConnectorRefResolver
} from '../../connector-cloud/connector-ref-resolution'

/**
 * Each name with GitHub's id where the cloud names it. One the cloud says the bot can't reach is refused,
 * unless it is already chosen (renamed or moved since): that one, like any the cloud can't look up now
 * (signed out, an older cloud, no answer), keeps what was saved for it, or its name alone.
 */
export async function gitHubReposForBot(
  botId: string,
  names: readonly string[],
  resolve: ConnectorRefResolver | null,
  saved: readonly BotGitHubRepo[] = []
): Promise<BotGitHubRepo[]> {
  return await Promise.all(
    parseGitHubRepoNames(names).map(async (fullName): Promise<BotGitHubRepo> => {
      const kept = saved.find((repo) => repo.fullName.toLowerCase() === fullName.toLowerCase())
      if (!resolve) {
        return kept ?? { fullName }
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
        if (error instanceof ConnectorRefNotFoundError && !kept) {
          throw error
        }
        return kept ?? { fullName }
      }
    })
  )
}
