import type { ClassifiedError } from '#shared/errors/classified-error'
import type { GitLabWorkItem, MRListState } from '#shared/gitlab/gitlab-types'
import type { Repo } from '#shared/repository/repo-types'
import {
  gitLabApiFor,
  type GitLabCapabilityChecks
} from '@/runtime/repository-gitlab/gitlab-owner-api'
import type { TaskPageGroups } from '../task-page-groups'
import { isGitLabIssueFilter, isGitLabMRFilter } from '../task-page-source-context'
import { gitLabTaskRepoSelector } from './gitlab-task-repo-selector'

type GitLabPage = TaskPageGroups['gitlabPage']

type GitLabTaskListQuery = { search: string } & (
  | { view: 'issues'; assignedToMe: boolean }
  | { view: 'mrs'; state: MRListState; involvement: GitLabPage['gitlabMRInvolvement'] }
)

/** Null while the filter still belongs to the other tab. */
export function gitLabTaskListQuery(
  view: 'issues' | 'mrs',
  filter: GitLabPage['activeGitlabFilter'],
  involvement: GitLabPage['gitlabMRInvolvement'],
  search: string
): GitLabTaskListQuery | null {
  if (view === 'issues') {
    return isGitLabIssueFilter(filter)
      ? { view, search, assignedToMe: filter === 'assigned-to-me' }
      : null
  }
  return isGitLabMRFilter(filter) ? { view, search, state: filter, involvement } : null
}

export async function readGitLabTaskList(
  repo: Repo,
  query: GitLabTaskListQuery,
  capabilityChecks: GitLabCapabilityChecks,
  wakeWslDistro: boolean
): Promise<{ items: GitLabWorkItem[]; error?: ClassifiedError }> {
  const selector = gitLabTaskRepoSelector(repo)
  const api = gitLabApiFor(selector, { capabilityChecks })
  const common = {
    ...selector,
    ...(query.search ? { query: query.search } : {}),
    ...(wakeWslDistro ? { wakeWslDistro } : {})
  }
  const { items, error } =
    query.view === 'issues'
      ? await api.listIssues({
          ...common,
          state: 'opened',
          assignee: query.assignedToMe ? '@me' : undefined,
          limit: 50
        })
      : await api.listMRs({
          ...common,
          state: query.state,
          ...(query.involvement ? { involvement: query.involvement } : {}),
          page: 1,
          perPage: 50
        })
  // Non-GitLab repos in mixed selections return not_found; omit them without a false failure banner.
  return { items, error: error?.type === 'not_found' ? undefined : error }
}
