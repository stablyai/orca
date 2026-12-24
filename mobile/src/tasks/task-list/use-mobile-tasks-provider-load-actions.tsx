import { useQueryClient } from '@tanstack/react-query'
import { translate } from '../../i18n/mobile-i18n'
import type { RuntimeHydrationModel } from '../screen-state/use-mobile-tasks-runtime-hydration'
import {
  readJiraConnection,
  reconcileJiraConnection
} from '../providers/jira/jira-mobile-connection'
import {
  JiraConnectRefusedError,
  jiraAccountConnect
} from '../providers/jira/mobile-jira-operations'
import {
  CROSS_REPO_DISPLAY_LIMIT,
  PER_REPO_FETCH_LIMIT,
  getTaskPagePerRepoLimit,
  getWorkItemCountedTotalPages
} from '../../../../src/shared/work-items/work-item-pagination'
import { isGitHubWorkItemsSshRemoteRequiredError } from '../../../../src/shared/github/work-items/work-item-ssh-error'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useCallback, useLayoutEffect, useRef } from 'react'
import { GITHUB_REPO_CONCURRENCY } from './mobile-tasks-options'
import type { LinearTeam, RepoSummary } from '../mobile-tasks-provider-detail-types'
import { mapWithConcurrency } from '../item-detail/mobile-tasks-item-mapping'
import { reconcileTeamSelection } from '../item-detail/mobile-tasks-reviewer-linear'
import { scopeGitHubTaskSearch } from '../../../../src/shared/work-items/task-github-search'
import {
  githubWorkItemCountRead,
  linearAccountStatusRead,
  linearWorkspaceTeamListRead
} from './mobile-task-list-operations'
import { TrackerAccountDestinationError, trackerAccountWriteClient } from './tracker-account-host'
import { taskSettingsWrite } from '../screen-state/mobile-task-runtime-operations'
import {
  resolveLinearStatusWorkspaceId,
  syncTaskHydrationLinearWorkspace
} from '../screen-state/task-queries'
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
  | 'setJiraConnection'
  | 'jiraStatusRequestIdRef'
  | 'setLinearConnected'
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
    setJiraConnection,
    jiraStatusRequestIdRef,
    setLinearConnected,
    setLinearTeams,
    setLinearWorkspaces,
    setSelectedLinearTeamIds,
    setSelectedLinearWorkspaceId,
    taskUiReady,
    tasksSupported
  } = model
  const queryClient = useQueryClient()
  // Mobile needs explicit status refreshes to observe desktop connection changes.
  // Untagged like the issue lists, so both follow the same host; only a fresh connect reads its own.
  const refreshJiraConnection = useCallback(
    async (statusClient?: RpcClient): Promise<void> => {
      if (!client || connState !== 'connected' || !tasksSupported) {
        return
      }
      const requestId = ++jiraStatusRequestIdRef.current
      const next = await readJiraConnection(statusClient ?? client)
      if (clientRef.current === client && jiraStatusRequestIdRef.current === requestId) {
        setJiraConnection((current) => reconcileJiraConnection(current, next))
      }
    },
    [client, clientRef, connState, tasksSupported, setJiraConnection, jiraStatusRequestIdRef]
  )

  // Throws the host's message (bad token, bad site URL) for the setup sheet to show.
  const connectJiraAccount = useCallback(
    async (args: { siteUrl: string; email: string; apiToken: string }): Promise<void> => {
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
      const reply = await jiraAccountConnect.request(target, { ...args, authType: 'cloud' })
      // An older tracker server refuses phone setup even when this desktop allows it.
      if (!reply.ok && reply.error.code === 'forbidden') {
        throw new JiraConnectRefusedError()
      }
      const result = jiraAccountConnect.interpret(reply)
      if (result.ok === false) {
        throw new Error(
          result.error ?? translate('tasks.listErrors.connectJiraFailed', 'Failed to connect Jira')
        )
      }
      if (clientRef.current !== client) {
        return
      }
      // A failed status read keeps the sheet open with its error; Connect again re-saves the same site.
      await refreshJiraConnection(target)
    },
    [
      client,
      clientRef,
      connState,
      hostCapabilities,
      hostId,
      jiraAccountBindingRef,
      refreshJiraConnection
    ]
  )

  const linearContextRequestId = useRef(0)
  const linearWorkspaceSwitch = useRef<{ pending: boolean } | null>(null)
  useLayoutEffect(() => {
    return () => {
      linearContextRequestId.current += 1
      linearWorkspaceSwitch.current = null
    }
  }, [client, connState, hostId, tasksSupported])

  const beginLinearWorkspaceSwitch = useCallback(() => {
    // The picker changes before the host saves it, so a status read can still report the old workspace.
    const selection = { pending: true }
    linearWorkspaceSwitch.current = selection
    linearContextRequestId.current += 1
    return {
      isCurrent: () => linearWorkspaceSwitch.current === selection,
      finish: () => {
        selection.pending = false
      }
    }
  }, [])

  const loadLinearContext = useCallback(async (): Promise<void> => {
    if (
      !client ||
      clientRef.current !== client ||
      connState !== 'connected' ||
      !tasksSupported ||
      linearWorkspaceSwitch.current?.pending
    ) {
      return
    }
    const requestId = ++linearContextRequestId.current
    const generation = client.getGeneration?.()
    const isCurrent = () =>
      linearContextRequestId.current === requestId &&
      clientRef.current === client &&
      client.getGeneration?.() === generation
    try {
      // Untagged like the team and issue reads, so all follow the same host.
      const statusReply = await linearAccountStatusRead.request(client)
      if (!isCurrent()) {
        return
      }
      const status = linearAccountStatusRead.interpret(statusReply)
      setLinearConnected(status.connected === true)
      if (status.connected !== true) {
        setLinearWorkspaces([])
        setLinearTeams([])
        setSelectedLinearTeamIds(new Set())
        setSelectedLinearWorkspaceId(null)
        syncTaskHydrationLinearWorkspace(queryClient, hostId, null)
        return
      }
      const workspaces = status.workspaces ?? []
      const workspaceId = resolveLinearStatusWorkspaceId(status)
      setLinearWorkspaces(workspaces)
      setSelectedLinearWorkspaceId(workspaceId)
      syncTaskHydrationLinearWorkspace(queryClient, hostId, workspaceId)

      const teamsReply = await linearWorkspaceTeamListRead.request(client, {
        workspaceId: workspaceId ?? undefined
      })
      if (!isCurrent()) {
        return
      }
      const teams = linearWorkspaceTeamListRead.interpret(teamsReply)
      setLinearTeams(teams)
      setSelectedLinearTeamIds(reconcileTeamSelection(teams, defaultLinearTeamSelectionRef.current))
    } catch (error) {
      if (isCurrent()) {
        throw error
      }
    }
  }, [client, clientRef, connState, hostId, queryClient, tasksSupported])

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
