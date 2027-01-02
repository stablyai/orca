import type { RuntimeHydrationModel } from '../screen-state/use-mobile-tasks-runtime-hydration'
import {
  isJiraLoginUsable,
  jiraLoginIdentity,
  saveJiraAccount,
  readJiraConnection,
  reconcileJiraConnection,
  type JiraRefreshOutcome
} from '../providers/jira/jira-mobile-connection'
import { isAnswerLost } from '../../transport/rpc/host-answer-lost'
import {
  CROSS_REPO_DISPLAY_LIMIT,
  PER_REPO_FETCH_LIMIT,
  getTaskPagePerRepoLimit,
  getWorkItemCountedTotalPages
} from '#shared/work-items/work-item-pagination'
import { isGitHubWorkItemsSshRemoteRequiredError } from '#shared/github/work-items/work-item-ssh-error'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useCallback } from 'react'
import { GITHUB_REPO_CONCURRENCY } from './mobile-tasks-options'
import type { LinearTeam, RepoSummary } from '../mobile-tasks-provider-detail-types'
import { mapWithConcurrency } from '../item-detail/mobile-tasks-item-mapping'
import { scopeGitHubTaskSearch } from '#shared/work-items/task-github-search'
import { githubWorkItemCountRead } from './mobile-task-list-operations'
import { useLinearWorkspaceContext } from './use-linear-workspace-context'
import {
  isCurrentTrackerTarget,
  TrackerAccountDestinationError,
  trackerAccountWriteClient
} from './tracker-account-host'
import { taskSettingsWrite } from '../screen-state/mobile-task-runtime-operations'
import {
  fetchGitHubItemsBatchRequest,
  fetchGitHubItemsPageRequest,
  shouldWakeWslForRepo,
  type GitHubItemsPageResult,
  type TasksWslWake
} from './github-work-item-list-fetch'

export { shouldWakeWslForRepo, type GitHubItemsPageResult, type TasksWslWake }

export type ProviderLoadActionsInput = Pick<
  RuntimeHydrationModel,
  | 'appliedQuery'
  | 'client'
  | 'clientRef'
  | 'connState'
  | 'defaultLinearTeamSelectionRef'
  | 'githubKind'
  | 'hostCapabilities'
  | 'hostId'
  | 'keepSettings'
  | 'jiraAccountBindingRef'
  | 'jiraConnection'
  | 'setJiraConnection'
  | 'jiraStatusRequestIdRef'
  | 'setLinearConnected'
  | 'setLinearNeedsReconnect'
  | 'setLinearTeams'
  | 'setLinearWorkspaces'
  | 'setSelectedLinearTeamIds'
  | 'setSelectedLinearWorkspaceId'
  | 'taskUiReady'
  | 'tasksSupported'
>

export function useMobileTasksProviderLoadActions<Model extends ProviderLoadActionsInput>(
  model: Model
) {
  const {
    appliedQuery,
    client,
    clientRef,
    connState,
    defaultLinearTeamSelectionRef,
    githubKind,
    hostCapabilities,
    hostId,
    keepSettings,
    jiraAccountBindingRef,
    jiraConnection,
    setJiraConnection,
    jiraStatusRequestIdRef,
    taskUiReady,
    tasksSupported
  } = model
  // Mobile needs explicit status refreshes to observe desktop connection changes.
  // Untagged like the issue lists, so both follow the same host; only a fresh connect reads its own.
  const refreshJiraConnection = useCallback(
    async (statusClient?: RpcClient, mode?: 'retry'): Promise<JiraRefreshOutcome> => {
      if (!client || connState !== 'connected' || !tasksSupported) {
        return 'unavailable'
      }
      const requestId = ++jiraStatusRequestIdRef.current
      const read = await readJiraConnection(statusClient ?? client).catch((error: unknown) => ({
        error
      }))
      // Checked even after a failed read: the saved computer may be offline because Tasks left it.
      if (
        mode === 'retry' &&
        statusClient &&
        !(await isCurrentTrackerTarget(client, statusClient))
      ) {
        return 'moved'
      }
      if ('error' in read) {
        throw read.error
      }
      if (clientRef.current !== client || jiraStatusRequestIdRef.current !== requestId) {
        return 'unavailable'
      }
      setJiraConnection((current) => (statusClient ? read : reconcileJiraConnection(current, read)))
      return 'refreshed'
    },
    [client, clientRef, connState, tasksSupported, setJiraConnection, jiraStatusRequestIdRef]
  )

  // Throws the host's message (bad token, bad site URL) for the setup sheet to show.
  const connectJiraAccount = useCallback(
    async (args: { siteUrl: string; email: string; apiToken: string }) => {
      if (!client || connState !== 'connected') {
        throw new Error('Not connected to this host')
      }
      const target = await trackerAccountWriteClient(jiraAccountBindingRef, client, {
        pairedHostId: hostId,
        hostCapabilities
      })
      if (clientRef.current !== client) {
        throw new TrackerAccountDestinationError('changed', true)
      }
      const binding = jiraAccountBindingRef.current
      const identity = jiraLoginIdentity(args)
      const pending =
        identity && !isJiraLoginUsable(jiraConnection, identity) ? identity : undefined
      if (binding) {
        binding.pending = pending
      }
      try {
        return await saveJiraAccount(target, args, async () => {
          if (clientRef.current === client) {
            await refreshJiraConnection(target)
          }
        })
      } catch (error) {
        if (!isAnswerLost(error) && binding && pending && binding.pending === pending) {
          binding.pending = undefined
        }
        throw error
      }
    },
    [
      client,
      clientRef,
      connState,
      hostCapabilities,
      hostId,
      jiraAccountBindingRef,
      jiraConnection,
      refreshJiraConnection
    ]
  )

  const { beginLinearWorkspaceSwitch, loadLinearContext } = useLinearWorkspaceContext(model)

  const persistLinearTeamSelection = useCallback(
    (teamIds: Set<string>, allTeams: LinearTeam[]) => {
      if (!client || !taskUiReady) {
        return
      }
      const selection = teamIds.size === allTeams.length ? null : [...teamIds]
      defaultLinearTeamSelectionRef.current = selection
      keepSettings({ defaultLinearTeamSelection: selection })
      void taskSettingsWrite
        .request(client, { defaultLinearTeamSelection: selection })
        .catch(() => {
          // Preference persistence is best-effort; the local picker already changed.
        })
    },
    [client, keepSettings, taskUiReady]
  )

  const fetchGitHubItemsPage = useCallback(
    async (
      requestClient: RpcClient,
      queriedRepos: RepoSummary[],
      taskPage = 0,
      isCurrent: () => boolean = () => true,
      options?: { wakeWslDistro?: TasksWslWake; query?: string; perRepoLimit?: number }
    ): Promise<GitHubItemsPageResult> =>
      fetchGitHubItemsPageRequest(
        requestClient,
        queriedRepos,
        options?.query ?? scopeGitHubTaskSearch(appliedQuery, githubKind),
        taskPage,
        isCurrent,
        options
      ),
    [appliedQuery, githubKind]
  )

  const fetchGitHubItemsBatch = useCallback(
    async (
      requestClient: RpcClient,
      queriedRepos: RepoSummary[],
      queries: readonly string[],
      taskPage = 0,
      isCurrent: () => boolean = () => true,
      options?: { wakeWslDistro?: TasksWslWake; perRepoLimit?: number }
    ): Promise<GitHubItemsPageResult[]> =>
      fetchGitHubItemsBatchRequest(
        requestClient,
        queriedRepos,
        queries,
        taskPage,
        isCurrent,
        options
      ),
    []
  )

  const countGitHubItemPages = useCallback(
    async (
      requestClient: RpcClient,
      queriedRepos: RepoSummary[],
      isCurrent: () => boolean = () => true,
      options?: { wakeWslDistro?: TasksWslWake }
    ): Promise<number> => {
      const counts = await mapWithConcurrency(
        queriedRepos,
        GITHUB_REPO_CONCURRENCY,
        async (repo) => {
          if (!isCurrent()) {
            return 0
          }
          try {
            const reply = await githubWorkItemCountRead.request(
              requestClient,
              {
                repo: `id:${repo.id}`,
                query: scopeGitHubTaskSearch(appliedQuery, githubKind),
                ...(shouldWakeWslForRepo(options?.wakeWslDistro, repo.path)
                  ? { wakeWslDistro: true }
                  : {})
              },
              { timeoutMs: 30_000 }
            )
            return githubWorkItemCountRead.interpret(reply)
          } catch (err) {
            const isExpectedSshSkip = isGitHubWorkItemsSshRemoteRequiredError(err)
            const logWorkItemCountFailure = isExpectedSshSkip ? console.log : console.warn
            logWorkItemCountFailure(
              '[mobile tasks] failed to count github work items',
              repo.id,
              isExpectedSshSkip && err instanceof Error ? err.message : err
            )
            return 0
          }
        }
      )
      return getWorkItemCountedTotalPages(
        counts,
        getTaskPagePerRepoLimit(queriedRepos.length, PER_REPO_FETCH_LIMIT, CROSS_REPO_DISPLAY_LIMIT)
      )
    },
    [appliedQuery, githubKind]
  )
  return {
    ...model,
    refreshJiraConnection,
    connectJiraAccount,
    beginLinearWorkspaceSwitch,
    loadLinearContext,
    persistLinearTeamSelection,
    fetchGitHubItemsPage,
    fetchGitHubItemsBatch,
    countGitHubItemPages
  }
}

export type ProviderLoadActionsModel = ReturnType<
  typeof useMobileTasksProviderLoadActions<RuntimeHydrationModel>
>
