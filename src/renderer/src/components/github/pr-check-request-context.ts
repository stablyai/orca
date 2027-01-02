import type { GitHubRuntimeHost } from '@/lib/work-items/github/github-source-runtime-context'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'

/** Which pull request a checks tab asks about, and whether the tab is still there for the answer. */
export type PRCheckRequestContext = {
  canUseChecksRepoContext: boolean
  runtimeHost: GitHubRuntimeHost | null
  sourceContext?: TaskSourceContext | null
  repoId: string | null
  repoPath: string | null
  item: GitHubWorkItem
  prRepo: GitHubRepositoryIdentity | null
  mountedRef: { current: boolean }
  texts: PRCheckRequestTexts
}

/** The pull request page and the item dialog are translated apart, so each brings its own words. */
export type PRCheckRequestTexts = {
  noDetails: () => string
  detailsFailed: () => string
  refreshNeedsRepository: () => string
  refreshFailed: () => string
  rerunRequested: () => string
  rerunsRequested: () => string
  rerunFailed: () => string
}
