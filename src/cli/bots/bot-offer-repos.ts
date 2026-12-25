// `orca bot connectors --offer github --repos`: the repository names a bot asks its owner to choose.
import { RuntimeClientError } from '../runtime/connection/types'
import { errorMessage } from '../../shared/errors/error-message'
import {
  GITHUB_REPOS_WITH_WORKSPACE,
  parseGitHubRepoNames
} from '../../shared/bots/connectors/bot-github-repos'

/** The names in --repos, or undefined without it; throws where it can't go with the offer. */
export function offeredGitHubRepos(
  source: string,
  workspace: string | undefined,
  reposFlag: string | undefined
): string[] | undefined {
  if (reposFlag === undefined) {
    return undefined
  }
  if (source !== 'github') {
    throw new RuntimeClientError('invalid_argument', '--repos goes with --offer github.')
  }
  if (workspace) {
    throw new RuntimeClientError('invalid_argument', GITHUB_REPOS_WITH_WORKSPACE)
  }
  try {
    return parseGitHubRepoNames([reposFlag])
  } catch (error) {
    throw new RuntimeClientError('invalid_argument', errorMessage(error))
  }
}
