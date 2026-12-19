import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isRepoHidden } from '../../../../shared/project/catalog/hidden-projects'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  runtimeRepoSelectorHostId,
  runtimeRepoSelectorText,
  type RuntimeRepoSelector
} from './runtime-repo-selector'

/** Which copy breaks a tie: hidden projects stay addressable, but a listed one wins by default. */
export type RepoSelectorHiddenPreference = 'visible' | 'hidden' | 'none'

type RepoSelectorCandidate = { id: string; path: string; hostId: string; hidden: boolean }

export class RepoSelectorAmbiguousError extends Error {
  readonly code = 'selector_ambiguous'
  constructor(readonly data: { selector: string; repos: RepoSelectorCandidate[] }) {
    super(
      [
        `More than one repo matches "${data.selector}":`,
        ...data.repos.map(
          (repo) =>
            `  id:${repo.id}  path:${repo.path}  host=${repo.hostId}${repo.hidden ? '  (hidden)' : ''}`
        )
      ].join('\n')
    )
  }
}

/** The one repo a selector names; `selectRepos` matches the selector text, the host narrows it. */
export function pickRepoSelectorMatch(
  repoSelector: RuntimeRepoSelector,
  selectRepos: (selector: string) => readonly Repo[],
  prefer: RepoSelectorHiddenPreference = 'visible'
): Repo {
  const selector = runtimeRepoSelectorText(repoSelector)
  const hostId = runtimeRepoSelectorHostId(repoSelector)
  const found = selectRepos(selector)
  const matches = hostId ? found.filter((repo) => getRepoExecutionHostId(repo) === hostId) : found
  if (matches.length === 1) {
    return matches[0]
  }
  if (matches.length === 0) {
    throw new Error('repo_not_found')
  }
  const preferred =
    prefer === 'none' ? [] : matches.filter((repo) => isRepoHidden(repo) === (prefer === 'hidden'))
  if (preferred.length === 1) {
    return preferred[0]
  }
  throw new RepoSelectorAmbiguousError({
    selector,
    repos: matches.map((repo) => ({
      id: repo.id,
      path: repo.path,
      hostId: getRepoExecutionHostId(repo),
      hidden: isRepoHidden(repo)
    }))
  })
}
