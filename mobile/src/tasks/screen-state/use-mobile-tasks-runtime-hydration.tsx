import { closeHiddenTrackerSetup } from '../task-list/tracker-setup-visibility'
import { replaceEqualDeep, useQueryClient } from '@tanstack/react-query'
import { reconcileJiraConnection } from '../providers/jira/jira-mobile-connection'
import { useHostQuery } from '../../query/host-query'
import { restoreStoredHostQueries } from '../../query/host-query-persistence'
import { connectionHostStatus } from '../../query/host-status-query'
import type { ClientSettingsActionsModel } from './use-mobile-tasks-client-settings-actions'
import { normalizeLinearFilter } from '../item-detail/mobile-tasks-item-mapping'
import { taskRuntimeStatusRead } from './mobile-task-runtime-operations'
import { firstPaintTaskKeys, NO_TASK_INPUT, TASKS_TARGET } from './task-query-storage'
import {
  readKeptTaskHydration,
  readTaskHydration,
  readTaskJiraStatus,
  taskHydrationQuery,
  taskHydrationWrites,
  type TaskHydration
} from './task-queries'
import { MOBILE_TASKS_CAPABILITY } from './mobile-tasks-capability'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  filterAvailableTaskProviders,
  isTaskIntegrationVisible,
  normalizeVisibleTaskProviders,
  resolveVisibleTaskProvider
} from '../../../../src/shared/work-items/task-providers'

import { translate } from '../../i18n/mobile-i18n'
import { EMPTY_GITHUB_PROJECT_SETTINGS } from '../task-list/mobile-tasks-options'

function providerView(
  settings: Pick<
    TaskHydration['settings'],
    'visibleTaskProviders' | 'jiraIntegrationVisible' | 'linearIntegrationVisible'
  >,
  glabInstalled: boolean,
  linearConnected: boolean
) {
  const preferredProviders = normalizeVisibleTaskProviders(settings.visibleTaskProviders).filter(
    (provider) => isTaskIntegrationVisible(settings, provider)
  )
  const linearIsConnected = linearConnected && isTaskIntegrationVisible(settings, 'linear')
  const availableProviders = filterAvailableTaskProviders(preferredProviders, {
    gitlabInstalled: glabInstalled,
    linearConnected: linearIsConnected
  })
  const visibleProviders =
    preferredProviders.includes('linear') && !availableProviders.includes('linear')
      ? [...availableProviders, 'linear' as const]
      : availableProviders
  return { preferredProviders, visibleProviders, linearIsConnected }
}

function useLiveTaskProviders(model: ClientSettingsActionsModel): void {
  const {
    client,
    hostId,
    jiraAccountBindingRef,
    linearAccountBindingRef,
    provider,
    setLinearConnected,
    setLinearApiKeyDraft,
    setLinearConnectState,
    setLinearConnectError,
    setShowJiraConnect,
    setShowLinearConnect,
    setVisibleProviders,
    setProvider,
    taskUiReady,
    visibleProviders
  } = model
  // Observe the same hydration as the opening read. On a host visibility change only update
  // the provider controls: replaying the whole saved view would overwrite an in-progress search.
  const { data: liveHydration } = useHostQuery(
    taskHydrationQuery,
    { hostId, client },
    TASKS_TARGET,
    NO_TASK_INPUT,
    { enabled: taskUiReady, staleTime: Infinity }
  )
  const { visibleTaskProviders, jiraIntegrationVisible, linearIntegrationVisible } =
    liveHydration?.settings ?? {}
  const glabInstalled = liveHydration?.glabInstalled
  const linearConnected = liveHydration?.linearConnected
  useLayoutEffect(() => {
    if (!taskUiReady || glabInstalled === undefined || linearConnected === undefined) {
      return
    }
    const next = providerView(
      { visibleTaskProviders, jiraIntegrationVisible, linearIntegrationVisible },
      glabInstalled,
      linearConnected
    )
    setVisibleProviders((current) => replaceEqualDeep(current, next.visibleProviders))
    setLinearConnected(next.linearIsConnected)
    closeHiddenTrackerSetup(
      { linearIntegrationVisible, jiraIntegrationVisible },
      {
        linearAccountBindingRef,
        jiraAccountBindingRef,
        setShowLinearConnect,
        setLinearApiKeyDraft,
        setLinearConnectState,
        setLinearConnectError,
        setShowJiraConnect
      }
    )
  }, [
    taskUiReady,
    visibleTaskProviders,
    jiraIntegrationVisible,
    linearIntegrationVisible,
    linearConnected,
    glabInstalled,
    jiraAccountBindingRef,
    linearAccountBindingRef,
    setLinearConnected,
    setLinearApiKeyDraft,
    setLinearConnectState,
    setLinearConnectError,
    setShowJiraConnect,
    setShowLinearConnect,
    setVisibleProviders
  ])

  useEffect(() => {
    if (visibleProviders.includes(provider)) {
      return
    }
    setProvider(resolveVisibleTaskProvider(provider, visibleProviders))
  }, [provider, setProvider, visibleProviders])
}

export function useMobileTasksRuntimeHydration(model: ClientSettingsActionsModel) {
  const {
    client,
    connState,
    defaultLinearTeamSelectionRef,
    hostId,
    resetGitHubItemsState,
    resetWorkspaceCreateState,
    setActionItem,
    setDetailPayload,
    setError,
    setGitlabMissing,
    setGithubProjectHiddenFieldIdsByView,
    setGithubProjectSettings,
    setGithubProjectTable,
    setItems,
    setLinearConnected,
    setLinearApiKeyDraft,
    setLinearConnectError,
    setLinearConnectState,
    setJiraConnection,
    jiraAccountBindingRef,
    linearAccountBindingRef,
    jiraStatusRequestIdRef,
    setLinearFilter,
    setLinearStatusPickerItem,
    setLinearTeams,
    setLinearWorkspaces,
    setMergeMethodProjectRow,
    setMergeMethodTaskItem,
    setOrcaYamlTrustPrompt,
    setPendingGitHubProjectViewSelection,
    setPendingHostedMerge,
    setPendingHostedStateChange,
    setPendingProjectGitHubMerge,
    setProjectRepoNotInOrca,
    setProjectRowDetail,
    setProjectRowItem,
    setRuntimeTaskSettings,
    setSelectedLinearTeamIds,
    setSelectedLinearWorkspaceId,
    setShowCreateTargetPicker,
    setShowCreateTask,
    setShowGitHubProjectPicker,
    setShowGitHubProjectViewPicker,
    setShowJiraConnect,
    setShowLinearConnect,
    setSelectedRepoIds,
    setShowFilterSheet,
    setTaskStateHydrated,
    setTasksSupportState,
    setTrustedOrcaHooks,
    setVisibleProviders,
    taskResumeRef
  } = model
  const queryClient = useQueryClient()
  // Bumped by Retry after a failed hydration, which leaves support unknown.
  const [hydrationAttempt, setHydrationAttempt] = useState(0)
  // Set once this screen has drawn a view, so a dropped connection keeps what the user has on screen.
  const viewShownRef = useRef(false)
  // What the screen draws: sources and filters. Safe from a stored copy, which nothing acts on.
  function applyView(hydration: TaskHydration): void {
    viewShownRef.current = true
    const { settings } = hydration
    const resume = hydration.ui?.taskResumeState ?? {}
    setGithubProjectHiddenFieldIdsByView(resume.githubProjectHiddenFieldIdsByView ?? {})

    const {
      preferredProviders,
      visibleProviders: nextVisibleProviders,
      linearIsConnected
    } = providerView(settings, hydration.glabInstalled, hydration.linearConnected)
    setLinearConnected(linearIsConnected)
    if (!linearIsConnected) {
      setLinearWorkspaces([])
      setLinearTeams([])
      setSelectedLinearTeamIds(new Set())
      setSelectedLinearWorkspaceId(null)
    } else if (hydration.linearWorkspaceId !== undefined) {
      setSelectedLinearWorkspaceId(hydration.linearWorkspaceId)
    }
    setSelectedRepoIds(new Set(settings.defaultRepoSelection ?? []))
    defaultLinearTeamSelectionRef.current = settings.defaultLinearTeamSelection ?? null
    setVisibleProviders(nextVisibleProviders)
    setGitlabMissing(preferredProviders.includes('gitlab') && !hydration.glabInstalled)
    setLinearFilter(normalizeLinearFilter(resume.linearPreset))
    setGithubProjectSettings(settings.githubProjects ?? EMPTY_GITHUB_PROJECT_SETTINGS)
  }

  // Until Tasks is ready the screen keeps the view it last had, from this document or an earlier launch.
  function applyKeptView(kept: ReturnType<typeof readKeptTaskHydration>): void {
    if (kept.hydration && !viewShownRef.current) {
      if (kept.jira) {
        setJiraConnection(kept.jira)
      }
      applyView(kept.hydration)
    }
  }

  // A screen opened in a document that booted on another route reads its stored view now.
  useEffect(() => {
    let stale = false
    void restoreStoredHostQueries(queryClient, firstPaintTaskKeys(hostId))
      .catch(() => {})
      .then(() => {
        if (!stale) {
          applyKeptView(readKeptTaskHydration(queryClient, hostId))
        }
      })
    return () => {
      stale = true
    }
  }, [hostId, queryClient])

  // Open items, the create sheet and the workspace form outlive reconnects so typed drafts survive; their drawers hide until Tasks is ready again.
  // A layout effect, so a revisit opens on the kept hydration before the first frame.
  useLayoutEffect(() => {
    function clearPendingTrackerSetup(): void {
      jiraAccountBindingRef.current = null
      linearAccountBindingRef.current = null
      setShowJiraConnect(false)
      setShowLinearConnect(false)
      setLinearApiKeyDraft('')
      setLinearConnectState('idle')
      setLinearConnectError('')
    }

    // A read from this document: Tasks acts on it (launch settings, hook trust, resume writes).
    function applyHydration(hydration: TaskHydration): void {
      setRuntimeTaskSettings(hydration.settings)
      setTrustedOrcaHooks(hydration.ui?.trustedOrcaHooks ?? {})
      taskResumeRef.current = hydration.ui?.taskResumeState ?? {}
      applyView(hydration)
      setTaskStateHydrated(true)
    }

    if (!client || connState !== 'connected') {
      taskResumeRef.current = {}
      setRuntimeTaskSettings({})
      setTrustedOrcaHooks({})
      setOrcaYamlTrustPrompt(null)
      setGithubProjectHiddenFieldIdsByView({})
      setTaskStateHydrated(false)
      setTasksSupportState({ kind: 'unknown', client: null })
      clearPendingTrackerSetup()
      setShowFilterSheet(false)
      setShowGitHubProjectPicker(false)
      setShowGitHubProjectViewPicker(false)
      setPendingGitHubProjectViewSelection(null)
      setProjectRepoNotInOrca(null)
      setDetailPayload(null)
      setProjectRowDetail(null)
      setShowCreateTargetPicker(false)
      setLinearStatusPickerItem(null)
      setPendingHostedMerge(null)
      setPendingProjectGitHubMerge(null)
      setPendingHostedStateChange(null)
      setMergeMethodTaskItem(null)
      setMergeMethodProjectRow(null)
      applyKeptView(readKeptTaskHydration(queryClient, hostId))
      return
    }

    let stale = false
    setTaskStateHydrated(false)
    setTasksSupportState({ kind: 'unknown', client })
    clearPendingTrackerSetup()
    setShowFilterSheet(false)
    setShowGitHubProjectPicker(false)
    setShowGitHubProjectViewPicker(false)
    setPendingGitHubProjectViewSelection(null)
    setProjectRepoNotInOrca(null)
    setDetailPayload(null)
    setProjectRowDetail(null)
    setShowCreateTargetPicker(false)
    setLinearStatusPickerItem(null)
    setPendingHostedMerge(null)
    setPendingProjectGitHubMerge(null)
    setPendingHostedStateChange(null)
    setMergeMethodTaskItem(null)
    setMergeMethodProjectRow(null)

    // A revisit opens on the hydration this document last read for the host; the reads below confirm or correct it.
    const kept = readKeptTaskHydration(queryClient, hostId)
    const landed = connectionHostStatus(client)
    let applied: TaskHydration | undefined
    if (
      kept.hydration &&
      !kept.stored &&
      landed &&
      taskRuntimeStatusRead.interpret(landed.reply).capabilities?.includes(MOBILE_TASKS_CAPABILITY)
    ) {
      setTasksSupportState({ kind: 'supported', client })
      if (kept.jira) {
        setJiraConnection(kept.jira)
      }
      applyHydration(kept.hydration)
      applied = kept.hydration
    } else {
      applyKeptView(kept)
    }

    const hydrateTaskState = async (): Promise<void> => {
      const statusReply = await taskRuntimeStatusRead.request(client)
      if (stale) {
        return
      }
      // Fence before interpretation so stale screens cannot raise refusals they no longer own.
      const status = taskRuntimeStatusRead.interpret(statusReply)
      if (!status.capabilities?.includes(MOBILE_TASKS_CAPABILITY)) {
        // Older hosts can pair without Tasks support; never send them task-specific methods.
        setTasksSupportState({ kind: 'unsupported', client })
        setItems([])
        resetGitHubItemsState()
        setGithubProjectTable(null)
        clearPendingTrackerSetup()
        setShowFilterSheet(false)
        setShowGitHubProjectPicker(false)
        setShowGitHubProjectViewPicker(false)
        setPendingGitHubProjectViewSelection(null)
        setActionItem(null)
        setProjectRowItem(null)
        setProjectRepoNotInOrca(null)
        setDetailPayload(null)
        setProjectRowDetail(null)
        setShowCreateTask(false)
        setShowCreateTargetPicker(false)
        setLinearStatusPickerItem(null)
        setPendingHostedMerge(null)
        setPendingProjectGitHubMerge(null)
        setPendingHostedStateChange(null)
        setMergeMethodTaskItem(null)
        setMergeMethodProjectRow(null)
        resetWorkspaceCreateState()
        setTaskStateHydrated(false)
        return
      }
      setTasksSupportState({ kind: 'supported', client })
      setError('')
      // Jira is advisory and must not delay the other providers.
      const jiraRequestId = ++jiraStatusRequestIdRef.current
      void readTaskJiraStatus(queryClient, hostId, client)
        .then((connection) => {
          if (!stale && jiraStatusRequestIdRef.current === jiraRequestId) {
            // Unchanged keeps its identity, so the list read it feeds is not restarted.
            setJiraConnection((current) =>
              replaceEqualDeep(
                current,
                current.sitePicked ? reconcileJiraConnection(current, connection) : connection
              )
            )
          }
        })
        .catch(() => {})
      const writes = taskHydrationWrites(queryClient, hostId)
      const fresh = await readTaskHydration(queryClient, hostId, client)
      if (stale) {
        return
      }
      if (applied && taskHydrationWrites(queryClient, hostId) !== writes) {
        // This phone changed a setting while the read was out; keep its view and re-read so the kept copy has the write.
        void readTaskHydration(queryClient, hostId, client).catch(() => {})
        return
      }
      if (applied && replaceEqualDeep(applied, fresh) === applied) {
        return
      }
      applyHydration(fresh)
    }

    void hydrateTaskState().catch((err) => {
      if (stale) {
        return
      }
      clearPendingTrackerSetup()
      setError(
        err instanceof Error
          ? err.message
          : translate('tasks.runtimeHydration.loadFailed', 'Failed to load Tasks settings')
      )
      // Back to unknown so the error offers the hydration retry; loadTasks no-ops until hydrated.
      setTasksSupportState({ kind: 'unknown', client })
      setTaskStateHydrated(false)
    })

    return () => {
      stale = true
    }
  }, [client, connState, hostId, hydrationAttempt])

  useLiveTaskProviders(model)

  return {
    ...model,
    retryTasksHydration: () => setHydrationAttempt((attempt) => attempt + 1)
  }
}

export type RuntimeHydrationModel = ReturnType<typeof useMobileTasksRuntimeHydration>
