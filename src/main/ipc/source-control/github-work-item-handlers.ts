import type { GhAccountBinding } from '../../../shared/github/accounts/account-binding'
import { OptionalGhAccountExpectation } from '../../../shared/rpc-contract/github/github-repo-target-params'
import { registerIpcHandlers, type IpcHandleRegistrar } from '../lazy-ipc-group'
import type { GitHubWorkItemChannel } from '../../../shared/github/github-ipc-channels'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../shared/github/repositories/repository-identity'
import type { GitHubPRFile } from '../../../shared/github/pull-requests/pull-request-types'
import type { GitHubCreateIssueFields } from '../../../shared/work-items/issue-mutation-types'
import type { TaskSourceContext } from '../../../shared/work-items/task-source-context'
import { countWorkItems } from '../../github/client/list/count-work-items'
import { createIssue } from '../../github/issues/issue-create'
import { getIssue, listIssues } from '../../github/issues/issues'
import { getWorkItem, getWorkItemByOwnerRepo } from '../../github/client/fetch/get-work-item'
import { listWorkItems } from '../../github/client/list/list-work-items'
import { listViewerPullRequests } from '../../github/client/list/viewer-pull-requests'
import type { ListViewerPullRequestsArgs } from '../../../shared/github/work-items/viewer-pull-requests'
import { getPRFileContents } from '../../github/pull-requests/files/pull-request-file-contents'
import { getWorkItemDetails } from '../../github/work-items/work-item-details'
import type { Store } from '../../persistence/loading-store/store'
import { dispatchWorkItem, type WorkItemArgs } from './github-work-item-args'
import {
  assertRegisteredGitHubRepo,
  getGitHubLocalGitOptionArgs,
  getGitHubRepoConnectionId,
  readGitHubRepoUnlessWslStopped,
  type GitHubRepoScopedArgs
} from '../../github/repositories/github-repo-routing'
import { broadcastGitHubWorkItemMutation } from '../../github/work-items/github-work-item-mutation-port'

// A sidebar card's issue retry is a background read too, so the refusal can't promise one.
const NO_WAKING_RETRY = { retryStartsIt: false }

export function registerGitHubWorkItemHandlers(
  store: Store,
  ipc: IpcHandleRegistrar<GitHubWorkItemChannel>
): void {
  registerIpcHandlers(ipc, {
    'gh:issue': (
      _event,
      args: {
        repoPath: string
        repoId?: string | null
        repoOwnerExecutionHostId?: string
        sourceContext?: TaskSourceContext | null
        number: number
        ownerRepo?: GitHubOwnerRepo
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      // Polled per sidebar card with a linked issue.
      return readGitHubRepoUnlessWslStopped(
        store,
        repo,
        () =>
          getIssue(
            repo.path,
            args.number,
            getGitHubRepoConnectionId(repo),
            getGitHubLocalGitOptionArgs(store, repo)[0],
            args.ownerRepo
          ),
        NO_WAKING_RETRY
      )
    },
    'gh:listIssues': (_event, args: { repoPath: string; limit?: number }) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      return listIssues(
        repo.path,
        args.limit,
        repo.issueSourcePreference,
        getGitHubRepoConnectionId(repo),
        ...getGitHubLocalGitOptionArgs(store, repo)
      ).then((result) => result.items)
    },
    'gh:createIssue': (
      _event,
      args: GitHubRepoScopedArgs & { title: string; body: string } & GitHubCreateIssueFields
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      const fields =
        args.labels !== undefined || args.assignees !== undefined
          ? { labels: args.labels, assignees: args.assignees }
          : undefined
      return createIssue(
        repo.path,
        args.title,
        args.body,
        repo.issueSourcePreference,
        getGitHubRepoConnectionId(repo),
        fields,
        ...getGitHubLocalGitOptionArgs(store, repo)
      )
    },
    'gh:listWorkItems': (
      _event,
      args: {
        repoPath: string
        repoId?: string
        limit?: number
        query?: string
        page?: number
        noCache?: boolean
        skipExhausted?: boolean
        /** A Tasks Refresh/Retry/search or single-repo open: a user act that may start the distro. */
        wakeWslDistro?: boolean
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      // A multi-repo Tasks open and the composer fan out across every repo: background, so no stopped WSL distro starts.
      return readGitHubRepoUnlessWslStopped(
        store,
        repo,
        () =>
          listWorkItems({
            repoPath: repo.path,
            limit: args.limit,
            query: args.query,
            page: args.page,
            preference: repo.issueSourcePreference,
            connectionId: getGitHubRepoConnectionId(repo),
            noCache: args.noCache,
            skipExhausted: args.skipExhausted,
            localGitOptions: getGitHubLocalGitOptionArgs(store, repo)[0]
          }),
        { wake: args.wakeWslDistro === true }
      )
    },
    'gh:listViewerPullRequests': (_event, args: ListViewerPullRequestsArgs) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      return readGitHubRepoUnlessWslStopped(
        store,
        repo,
        () =>
          listViewerPullRequests(
            repo.path,
            { query: args.query, limit: args.limit, page: args.page, noCache: args.noCache },
            repo.issueSourcePreference,
            getGitHubRepoConnectionId(repo),
            ...getGitHubLocalGitOptionArgs(store, repo)
          ),
        { wake: args.wakeWslDistro === true }
      )
    },
    'gh:countWorkItems': (
      _event,
      args: { repoPath: string; query?: string; wakeWslDistro?: boolean }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      return readGitHubRepoUnlessWslStopped(
        store,
        repo,
        () =>
          countWorkItems(
            repo.path,
            args.query,
            repo.issueSourcePreference,
            getGitHubRepoConnectionId(repo),
            ...getGitHubLocalGitOptionArgs(store, repo)
          ),
        { wake: args.wakeWslDistro === true }
      )
    },
    'gh:workItem': (_event, args: WorkItemArgs & { wakeWslDistro?: boolean }) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      const read = async () =>
        dispatchWorkItem(
          args,
          repo,
          (...params) => getWorkItem(...params, { rejectOnFailure: true }),
          getGitHubLocalGitOptionArgs(store, repo)[0]
        )
      return readGitHubRepoUnlessWslStopped(store, repo, read, {
        wake: args.wakeWslDistro === true
      })
    },
    'gh:workItemByOwnerRepo': (
      _event,
      args: {
        repoPath: string
        owner: string
        repo: string
        host?: string
        number: number
        type: 'issue' | 'pr'
        preview?: boolean
        speculative?: boolean
        omitMergeSettings?: boolean
        /** A submit, pasted link or Refresh may start a stopped WSL distro. */
        wakeWslDistro?: boolean
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      const read = () =>
        getWorkItemByOwnerRepo(
          repo.path,
          { owner: args.owner, repo: args.repo, ...(args.host ? { host: args.host } : {}) },
          args.number,
          args.type,
          getGitHubRepoConnectionId(repo),
          getGitHubLocalGitOptionArgs(store, repo)[0],
          {
            preview: args.preview === true,
            speculative: args.speculative === true,
            omitMergeSettings: args.omitMergeSettings === true
          }
        )
      return readGitHubRepoUnlessWslStopped(store, repo, read, {
        wake: args.wakeWslDistro === true
      })
    },
    'gh:workItemDetails': (
      _event,
      args: WorkItemArgs & {
        ownerRepo?: GitHubOwnerRepo
        canonical?: boolean
        expectedGhAccount?: GhAccountBinding | null
        /** A dialog opened by a click, Retry or Refresh may start a stopped WSL distro. */
        wakeWslDistro?: boolean
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      const expectedGhAccount = OptionalGhAccountExpectation.parse(args.expectedGhAccount)
      const read = async () =>
        dispatchWorkItem(
          args,
          repo,
          expectedGhAccount !== undefined
            ? (...params) =>
                getWorkItemDetails(
                  ...params,
                  args.ownerRepo,
                  args.ownerRepo ? args.canonical === true : false,
                  expectedGhAccount
                )
            : args.ownerRepo
              ? (...params) =>
                  getWorkItemDetails(...params, args.ownerRepo, args.canonical === true)
              : getWorkItemDetails,
          getGitHubLocalGitOptionArgs(store, repo)[0]
        )
      return readGitHubRepoUnlessWslStopped(store, repo, read, {
        wake: args.wakeWslDistro === true
      })
    },
    'gh:notifyWorkItemMutated': (
      event,
      args: { repoPath: string; repoId?: string; type: 'issue' | 'pr'; number: number }
    ) => {
      const repo = args.repoId
        ? store.getRepos().find((candidate) => candidate.id === args.repoId)
        : assertRegisteredGitHubRepo(args, store)
      if (!repo) {
        return false
      }
      if (
        (args.type !== 'issue' && args.type !== 'pr') ||
        typeof args.number !== 'number' ||
        !Number.isInteger(args.number) ||
        args.number < 1
      ) {
        return false
      }
      broadcastGitHubWorkItemMutation(
        { repoPath: repo.path, repoId: repo.id, type: args.type, number: args.number },
        event.sender.id
      )
      return true
    },
    'gh:prFileContents': (
      _event,
      args: {
        repoPath: string
        prNumber: number
        prRepo?: GitHubOwnerRepo | null
        path: string
        oldPath?: string
        status: GitHubPRFile['status']
        headSha: string
        baseSha: string
        /** A Reload or expand click may start a stopped WSL distro; a section scrolled in may not. */
        wakeWslDistro?: boolean
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      const read = (): ReturnType<typeof getPRFileContents> =>
        getPRFileContents({
          repoPath: repo.path,
          connectionId: getGitHubRepoConnectionId(repo),
          localGitOptions: getGitHubLocalGitOptionArgs(store, repo)[0],
          prRepo: args.prRepo ?? null,
          prNumber: args.prNumber,
          path: args.path,
          oldPath: args.oldPath,
          status: args.status,
          headSha: args.headSha,
          baseSha: args.baseSha
        })
      return readGitHubRepoUnlessWslStopped(store, repo, read, {
        wake: args.wakeWslDistro === true
      })
    }
  })
}
