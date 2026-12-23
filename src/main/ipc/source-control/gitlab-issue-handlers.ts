import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { GitLabIssueUpdate, GitLabWorkItem } from '../../../shared/gitlab/gitlab-types'
import type { TaskSourceContext } from '../../../shared/work-items/task-source-context'
import type { Store } from '../../persistence/loading-store/store'
import {
  gitLabIssueSearchQueryError,
  gitLabLabelFilterError,
  normalizeGitLabIssueAssignee,
  normalizeGitLabIssueListState,
  normalizeGitLabPositiveInteger,
  normalizeGitLabSearchQuery
} from '../../gitlab/requests/gitlab-preload-args'
import {
  addIssueComment,
  createIssue,
  getIssue,
  listIssues
} from '../../gitlab/issues/gitlab-issue-queries'
import {
  listAssignableUsers,
  listLabels
} from '../../gitlab/projects/project-label-and-member-lookup'
import { updateIssue } from '../../gitlab/issues/issue-update'

import {
  type GitLabRepoSelectorArgs,
  assertRegisteredRepo,
  localGitOptionArgs,
  readGitLabRepoUnlessWslStopped,
  repoConnectionId
} from './gitlab-repo-access'

export function registerGitLabIssueHandlers(store: Store, ipc: IpcHandleRegistrar): void {
  ipc.handle('gitlab:issue', async (_event, args: GitLabRepoSelectorArgs & { number: number }) => {
    const repo = assertRegisteredRepo(args, store)
    return getIssue(
      repo.path,
      args.number,
      repoConnectionId(repo),
      ...localGitOptionArgs(store, repo)
    )
  })

  ipc.handle(
    'gitlab:listIssues',
    async (
      _event,
      args: {
        repoPath: string
        repoId?: string | null
        sourceContext?: TaskSourceContext | null
        state?: 'opened' | 'closed' | 'all'
        assignee?: string
        limit?: number
        page?: number
        query?: string
        wakeWslDistro?: boolean
        labels?: string[]
      }
    ) => {
      const repo = assertRegisteredRepo(args, store)
      const queryError = gitLabIssueSearchQueryError(args.query)
      if (queryError) {
        return { items: [], totalPages: 0, error: queryError }
      }
      const labelError = gitLabLabelFilterError(args.labels)
      if (labelError) {
        return { items: [], totalPages: 0, error: labelError }
      }
      const limit = normalizeGitLabPositiveInteger(args.limit, 20, 100)
      const page = normalizeGitLabPositiveInteger(args.page, 1, 10_000)
      const state = normalizeGitLabIssueListState(args.state)
      const assignee = normalizeGitLabIssueAssignee(args.assignee)
      const result = await readGitLabRepoUnlessWslStopped(
        store,
        repo,
        (localGitArgs) =>
          listIssues(
            repo.path,
            limit,
            repo.issueSourcePreference,
            state,
            assignee,
            repoConnectionId(repo),
            localGitArgs[0] ?? {},
            page,
            normalizeGitLabSearchQuery(args.query),
            args.labels
          ),
        args.wakeWslDistro
      )
      // Tasks shares MR/issue row rendering through the WorkItem shape.
      const workItems: GitLabWorkItem[] = result.items.map((issue) => ({
        id: `gitlab-issue-${repo.id}-${issue.number}`,
        type: 'issue' as const,
        number: issue.number,
        title: issue.title,
        state: issue.state,
        url: issue.url,
        labels: issue.labels,
        updatedAt: issue.updatedAt ?? '',
        author: issue.author ?? null,
        repoId: repo.id
      }))
      return {
        items: workItems,
        totalPages: result.totalPages,
        ...(result.error ? { error: result.error } : {})
      }
    }
  )

  ipc.handle(
    'gitlab:createIssue',
    async (_event, args: GitLabRepoSelectorArgs & { title: string; body: string }) => {
      const repo = assertRegisteredRepo(args, store)
      return createIssue(
        repo.path,
        args.title,
        args.body,
        repo.issueSourcePreference,
        repoConnectionId(repo),
        ...localGitOptionArgs(store, repo)
      )
    }
  )

  ipc.handle(
    'gitlab:updateIssue',
    async (
      _event,
      args: GitLabRepoSelectorArgs & { number: number; updates: GitLabIssueUpdate }
    ) => {
      const repo = assertRegisteredRepo(args, store)
      return updateIssue(
        repo.path,
        args.number,
        args.updates,
        repo.issueSourcePreference,
        repoConnectionId(repo),
        undefined,
        ...localGitOptionArgs(store, repo)
      )
    }
  )

  ipc.handle(
    'gitlab:addIssueComment',
    async (_event, args: GitLabRepoSelectorArgs & { number: number; body: string }) => {
      const repo = assertRegisteredRepo(args, store)
      return addIssueComment(
        repo.path,
        args.number,
        args.body,
        repo.issueSourcePreference,
        repoConnectionId(repo),
        undefined,
        ...localGitOptionArgs(store, repo)
      )
    }
  )

  ipc.handle(
    'gitlab:listLabels',
    async (_event, args: GitLabRepoSelectorArgs & { wakeWslDistro?: boolean }) => {
      const repo = assertRegisteredRepo(args, store)
      return readGitLabRepoUnlessWslStopped(
        store,
        repo,
        (localGitArgs) =>
          listLabels(
            repo.path,
            repo.issueSourcePreference,
            repoConnectionId(repo),
            ...localGitArgs
          ),
        args.wakeWslDistro
      )
    }
  )

  ipc.handle(
    'gitlab:listAssignableUsers',
    async (_event, args: GitLabRepoSelectorArgs & { wakeWslDistro?: boolean }) => {
      const repo = assertRegisteredRepo(args, store)
      return readGitLabRepoUnlessWslStopped(
        store,
        repo,
        (localGitArgs) =>
          listAssignableUsers(
            repo.path,
            repo.issueSourcePreference,
            repoConnectionId(repo),
            ...localGitArgs
          ),
        args.wakeWslDistro
      )
    }
  )
}
