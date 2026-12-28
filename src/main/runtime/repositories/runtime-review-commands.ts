import type { LocalProjectGhExecOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import type { HostPRCache } from '../../github/pull-requests/refresh/host-pr-cache-backfill'
import type { StatsCollector } from '../../stats/collector'
import { recordGitLabProjectRecent } from '../../gitlab/projects/gitlab-project-recents'
import type { Repo } from '#shared/repository/repo-types'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import {
  LazyRuntimeGitHubIssueCommentCommands,
  LazyRuntimeGitHubProjectCommands,
  LazyRuntimeGitHubReviewMutationCommands,
  LazyRuntimeGitHubReviewQueryCommands
} from '../integrations/github/lazy-runtime-github-review-commands'
import {
  LazyRuntimeGitLabMutationCommands,
  LazyRuntimeGitLabQueryCommands
} from '../integrations/gitlab/lazy-runtime-gitlab-commands'
import {
  LazyRuntimeAzureBoardsCommands,
  LazyRuntimeAzureDevOpsReviewCommands
} from '../integrations/azure-boards/lazy-runtime-azure-devops-commands'
import type { RuntimeRepoSelector } from '../workspaces/catalog/runtime-repo-selector'
import {
  LazyRuntimeGitHubRepositoryQueryCommands,
  LazyRuntimeHostedReviewCommands
} from './lazy-runtime-repository-review-commands'

type HostedReviewDependencies = ConstructorParameters<typeof LazyRuntimeHostedReviewCommands>[0]

export type RuntimeReviewCommandHost = {
  getStore: () => RuntimeStore | null
  resolveRepo: (selector: RuntimeRepoSelector) => Promise<Repo>
  getLocalGitArgs: (repo: Repo) => [] | [LocalProjectGhExecOptions]
  resolveTarget: HostedReviewDependencies['resolveTarget']
  getExecutionOptions: HostedReviewDependencies['getExecutionOptions']
  getStats: () => StatsCollector | null
  getPRCache: () => HostPRCache | null
}

/** The GitHub, GitLab and Azure DevOps commands this host serves: reviews, issues, projects and their comments. */
export class RuntimeReviewCommands {
  readonly hostedReviews: LazyRuntimeHostedReviewCommands
  readonly gitHubRepositoryQueries: LazyRuntimeGitHubRepositoryQueryCommands
  readonly gitLabQueries: LazyRuntimeGitLabQueryCommands
  readonly gitLabMutations: LazyRuntimeGitLabMutationCommands
  readonly gitHubReviewQueries: LazyRuntimeGitHubReviewQueryCommands
  readonly gitHubReviewMutations: LazyRuntimeGitHubReviewMutationCommands
  readonly gitHubIssueComments: LazyRuntimeGitHubIssueCommentCommands
  readonly gitHubProjects = new LazyRuntimeGitHubProjectCommands()
  readonly azureBoards: LazyRuntimeAzureBoardsCommands
  readonly azureDevOpsReviews: LazyRuntimeAzureDevOpsReviewCommands

  constructor(host: RuntimeReviewCommandHost) {
    const { getStore, resolveRepo, getLocalGitArgs, resolveTarget } = host
    const repo = { resolveRepo, getLocalGitArgs }
    this.hostedReviews = new LazyRuntimeHostedReviewCommands({
      resolveRepo,
      resolveTarget,
      getExecutionOptions: host.getExecutionOptions,
      recordCreated: (repoId, number, url) => {
        const stats = host.getStats()
        if (!stats || stats.hasCountedPR(url)) {
          return
        }
        stats.record({
          type: 'pr_created',
          at: Date.now(),
          repoId,
          meta: { prNumber: number, prUrl: url }
        })
      },
      recordPROutcome: (...args) => host.getPRCache()?.record(...args)
    })
    this.gitHubRepositoryQueries = new LazyRuntimeGitHubRepositoryQueryCommands(repo)
    this.azureBoards = new LazyRuntimeAzureBoardsCommands(repo)
    this.azureDevOpsReviews = new LazyRuntimeAzureDevOpsReviewCommands(repo)
    this.gitLabQueries = new LazyRuntimeGitLabQueryCommands({
      ...repo,
      recordProjectRecent: (projectRef) => {
        const store = getStore()
        if (!store?.updateSettings) {
          return
        }
        recordGitLabProjectRecent(
          {
            getSettings: () => store.getSettings(),
            updateSettings: (updates) => store.updateSettings?.(updates)
          },
          projectRef.host,
          projectRef.path
        )
      }
    })
    this.gitLabMutations = new LazyRuntimeGitLabMutationCommands(repo)
    this.gitHubReviewQueries = new LazyRuntimeGitHubReviewQueryCommands(repo)
    this.gitHubReviewMutations = new LazyRuntimeGitHubReviewMutationCommands(repo)
    this.gitHubIssueComments = new LazyRuntimeGitHubIssueCommentCommands({ ...repo, resolveTarget })
  }
}
