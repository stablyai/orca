import { translate } from '../../i18n/mobile-i18n'
import { linearIssueReadFailureMessage } from '#shared/secure-storage/integration-credential-errors'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '#shared/gitlab/gitlab-types'
import type { LinearIssue } from '#shared/linear/issue-types'
import type { BaseRefSearchResult } from '#shared/repository/repo-types'
import {
  isSmartWorkspaceSourceQueryWithinLimit,
  type SmartNameMode
} from '#shared/new-workspace/smart-workspace-source-results'
import { wslStoppedRefusalWithoutRetry } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isGitHubWorkItemsSshRemoteRequiredError } from '#shared/github/work-items/work-item-ssh-error'
import type { MrStateFilter } from './mobile-composer-source-types'
import type { JiraIssue, JiraSiteSelection } from '#shared/jira/jira-types'
import {
  searchBranches,
  searchGitHubItems,
  searchGitLabItems,
  searchJiraIssues,
  searchLinearIssues
} from './smart-source-search-requests'

export type SmartFanOutResult = {
  githubItems: GitHubWorkItem[]
  gitlabItems: GitLabWorkItem[]
  linearIssues: LinearIssue[]
  jiraIssues: JiraIssue[]
  branches: BaseRefSearchResult[]
  needsGitHubRemote: boolean
  error: string
}

const EMPTY: Omit<SmartFanOutResult, 'needsGitHubRemote' | 'error'> = {
  githubItems: [],
  gitlabItems: [],
  linearIssues: [],
  jiraIssues: [],
  branches: []
}

function shouldSearchGitHub(mode: SmartNameMode, githubAvailable: boolean): boolean {
  return githubAvailable && (mode === 'smart' || mode === 'github')
}

function shouldSearchGitLab(mode: SmartNameMode, gitlabAvailable: boolean): boolean {
  return gitlabAvailable && (mode === 'smart' || mode === 'gitlab')
}

function shouldSearchLinear(mode: SmartNameMode, linearAvailable: boolean): boolean {
  return linearAvailable && (mode === 'smart' || mode === 'linear')
}

function shouldSearchJira(mode: SmartNameMode, jiraAvailable: boolean): boolean {
  return jiraAvailable && mode === 'jira'
}

function shouldSearchBranches(mode: SmartNameMode, query: string): boolean {
  return mode === 'branches' || (mode === 'smart' && query.trim().length > 0)
}

type FanOutArgs = {
  client: RpcClient
  mode: SmartNameMode
  query: string
  repoId: string | null
  githubAvailable: boolean
  gitlabAvailable: boolean
  linearAvailable: boolean
  jiraAvailable: boolean
  mrStateFilter: MrStateFilter
  linearWorkspaceId: string | null | undefined
  jiraSiteId: JiraSiteSelection | null | undefined
}

// Smart mode tolerates individual provider failures; single-provider modes surface them. Preserve provider-order results.
export async function fanOutSmartSearch(args: FanOutArgs): Promise<SmartFanOutResult> {
  if (!isSmartWorkspaceSourceQueryWithinLimit(args.query)) {
    // Bound outbound searches too: oversized pasted input must never fan out to provider CLIs or SSH hosts.
    return { ...EMPTY, needsGitHubRemote: false, error: '' }
  }
  const {
    client,
    mode,
    query,
    repoId,
    githubAvailable,
    gitlabAvailable,
    linearAvailable,
    jiraAvailable,
    mrStateFilter
  } = args
  const isSmart = mode === 'smart'
  const tasks = {
    github:
      shouldSearchGitHub(mode, githubAvailable) && repoId
        ? searchGitHubItems(client, repoId, query)
        : null,
    gitlab:
      shouldSearchGitLab(mode, gitlabAvailable) && repoId
        ? searchGitLabItems(client, repoId, query, mrStateFilter)
        : null,
    linear: shouldSearchLinear(mode, linearAvailable)
      ? searchLinearIssues(client, query, args.linearWorkspaceId)
      : null,
    jira: shouldSearchJira(mode, jiraAvailable)
      ? searchJiraIssues(client, query, args.jiraSiteId)
      : null,
    branches:
      shouldSearchBranches(mode, query) && repoId ? searchBranches(client, repoId, query) : null
  }
  const [github, gitlab, linear, jira, branches] = await Promise.allSettled([
    tasks.github ?? Promise.resolve<GitHubWorkItem[]>([]),
    tasks.gitlab ?? Promise.resolve<GitLabWorkItem[]>([]),
    tasks.linear ?? Promise.resolve({ issues: [], error: undefined }),
    tasks.jira ?? Promise.resolve<JiraIssue[]>([]),
    tasks.branches ?? Promise.resolve<BaseRefSearchResult[]>([])
  ])

  let needsGitHubRemote = false
  let error = ''
  const fail = (reason: unknown) => {
    if (!isSmart) {
      // The picker has no Retry and its searches never wake WSL, so don't offer one.
      error =
        wslStoppedRefusalWithoutRetry(reason) ??
        (reason instanceof Error
          ? reason.message
          : translate('newWorkspace.errors.searchFailed', 'Search failed'))
    }
  }
  if (github.status === 'rejected') {
    if (isGitHubWorkItemsSshRemoteRequiredError(github.reason)) {
      needsGitHubRemote = true
    } else {
      fail(github.reason)
    }
  }
  if (gitlab.status === 'rejected') {
    fail(gitlab.reason)
  }
  if (linear.status === 'rejected') {
    fail(new Error(linearIssueReadFailureMessage(linear.reason)))
  } else if (linear.value.error !== undefined) {
    fail(new Error(linearIssueReadFailureMessage(linear.value.error)))
  }
  if (jira.status === 'rejected') {
    fail(jira.reason)
  }
  if (branches.status === 'rejected') {
    fail(branches.reason)
  }

  return {
    ...EMPTY,
    githubItems: github.status === 'fulfilled' ? github.value : [],
    gitlabItems: gitlab.status === 'fulfilled' ? gitlab.value : [],
    linearIssues: linear.status === 'fulfilled' ? linear.value.issues : [],
    jiraIssues: jira.status === 'fulfilled' ? jira.value : [],
    branches: branches.status === 'fulfilled' ? branches.value : [],
    needsGitHubRemote,
    error
  }
}
