import { replaceEqualDeep, useQueryClient } from '@tanstack/react-query'
import {
  isJiraLoginUsable,
  reconcileJiraConnection,
  withJiraOpeningSelection,
  type MobileJiraConnection
} from '../providers/jira/jira-mobile-connection'
import { restoreStoredHostQueries } from '../../query/host-query-persistence'
import { connectionHostStatus } from '../../query/host-status-query'
import type { ClientSettingsActionsModel } from './use-mobile-tasks-client-settings-actions'
import type { OpenTaskItem } from '../item-detail/use-open-task-item'
import type { OpenProjectRow } from '../project-board/use-open-project-row'
import type { ProjectBoardState } from '../project-board/use-project-board-state'
import type { WorkspaceCreationState } from '../workspace-creation/use-workspace-creation-state'
import { normalizeLinearFilter } from '../item-detail/mobile-tasks-item-mapping'
import { taskRuntimeStatusRead } from './mobile-task-runtime-operations'
import { firstPaintTaskKeys } from './task-query-storage'
import {
  readKeptTaskHydration,
  readTaskHydration,
  readTaskJiraStatus,
  taskHydrationWrites,
  type TaskHydration
} from './task-queries'
import { MOBILE_TASKS_CAPABILITY } from './mobile-tasks-capability'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  filterAvailableTaskProviders,
  normalizeVisibleTaskProviders
} from '#shared/work-items/task-providers'

import { translate } from '../../i18n/mobile-i18n'
import { failedWithConnection } from '../../transport/rpc/lost-reply'
import { EMPTY_GITHUB_PROJECT_SETTINGS } from '../task-list/mobile-tasks-options'

export function useMobileTasksRuntimeHydration(
  model: ClientSettingsActionsModel,
  workspaceCreation: Pick<
    WorkspaceCreationState,
    'closeOrcaYamlTrustPrompt' | 'closeWorkspaceCreation'
  >,
  board: Pick<
    ProjectBoardState,
    | 'closeBoardPickers'
    | 'setGithubProjectHiddenFieldIdsByView'
    | 'setGithubProjectSettings'
    | 'setGithubProjectTable'
  >,
  openRow: Pick<OpenProjectRow, 'closeProjectRow' | 'setProjectRepoNotInOrca'>,
  openItem: Pick<OpenTaskItem, 'setActionItem'>
) {
  const { setActionItem } = openItem
  const { closeProjectRow, setProjectRepoNotInOrca } = openRow
  const {
    closeBoardPickers,
    setGithubProjectHiddenFieldIdsByView,
    setGithubProjectSettings,
    setGithubProjectTable
  } = board
  const { closeOrcaYamlTrustPrompt, closeWorkspaceCreation } = workspaceCreation
  const {
    client,
    connState,
    defaultLinearTeamSelectionRef,
    hostId,
    resetGitHubItemsState,
    setError,
    setGithubMissing,
    setGitlabMissing,
    setItems,
    setLinearConnected,
    setLinearNeedsReconnect,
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
    setMergeMethodTaskItem,
    setPendingHostedMerge,
    setPendingHostedStateChange,
    setRuntimeTaskSettings,
    setSelectedLinearTeamIds,
    setSelectedLinearWorkspaceId,
    setShowCreateTargetPicker,
    setShowCreateTask,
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

    const preferredProviders = normalizeVisibleTaskProviders(settings.visibleTaskProviders)
    const linearIsConnected = hydration.linearConnected
    const availableProviders = filterAvailableTaskProviders(preferredProviders, {
      gitlabInstalled: hydration.glabInstalled,
      linearConnected: linearIsConnected
    })
    const nextVisibleProviders =
      preferredProviders.includes('linear') && !availableProviders.includes('linear')
        ? [...availableProviders, 'linear' as const]
        : availableProviders
    setLinearConnected(linearIsConnected)
    setLinearNeedsReconnect(hydration.linearNeedsReconnect === true)
    if (!linearIsConnected) {
      setLinearWorkspaces([])
      setLinearTeams([])
      setSelectedLinearTeamIds(new Set())
      setSelectedLinearWorkspaceId(null)
    } else if (hydration.linearWorkspaceId !== undefined) {
      setSelectedLinearWorkspaceId(hydration.linearWorkspaceId)
      setSelectedLinearTeamIds((current) =>
        current.size > 0 ? current : new Set(hydration.linearTeamIds)
      )
    }
    setSelectedRepoIds(new Set(settings.defaultRepoSelection ?? []))
    defaultLinearTeamSelectionRef.current = settings.defaultLinearTeamSelection ?? null
    setVisibleProviders(nextVisibleProviders)
    setGithubMissing(hydration.ghMissing === true)
    setGitlabMissing(preferredProviders.includes('gitlab') && !hydration.glabInstalled)
    setLinearFilter(normalizeLinearFilter(resume.linearPreset))
    setGithubProjectSettings(settings.githubProjects ?? EMPTY_GITHUB_PROJECT_SETTINGS)
  }

  function applyKeptJira(jira: MobileJiraConnection): void {
    const binding = jiraAccountBindingRef.current
    const next = binding ? withJiraOpeningSelection(jira, binding.openingSelection) : jira
    setJiraConnection((current) => replaceEqualDeep(current, next))
  }

  // Until Tasks is ready the screen keeps the view it last had, from this document or an earlier launch.
  function applyKeptView(kept: ReturnType<typeof readKeptTaskHydration>): void {
    if (kept.hydration && !viewShownRef.current) {
      if (kept.jira) {
        applyKeptJira(kept.jira)
      }
      applyView(kept.hydration)
    }
  }

  function closeLinearSetup(): void {
    setShowLinearConnect(false)
    setLinearApiKeyDraft('')
    setLinearConnectState('idle')
    setLinearConnectError('')
  }

  function clearPendingTrackerSetup(): void {
    jiraAccountBindingRef.current = null
    linearAccountBindingRef.current = null
    setShowJiraConnect(false)
    closeLinearSetup()
    setShowFilterSheet(false)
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

  // Another paired host's setup must not keep the token typed for this one.
  useLayoutEffect(() => clearPendingTrackerSetup, [hostId])

  // Open items, Filter and every sheet that is typed in outlive reconnects; their actions wait until Tasks is ready again.
  // A layout effect, so a revisit opens on the kept hydration before the first frame.
  useLayoutEffect(() => {
    // A read from this document: Tasks acts on it (launch settings, hook trust, resume writes).
    function applyHydration(hydration: TaskHydration): void {
      setRuntimeTaskSettings(hydration.settings)
      setTrustedOrcaHooks(hydration.ui?.trustedOrcaHooks ?? {})
      taskResumeRef.current = hydration.ui?.taskResumeState ?? {}
      applyView(hydration)
      // The connect whose answer was lost did go through; a login still refused or unreadable proves nothing.
      if (hydration.linearConnected && !hydration.linearNeedsReconnect) {
        closeLinearSetup()
      }
      setTaskStateHydrated(true)
    }

    if (!client || connState !== 'connected') {
      taskResumeRef.current = {}
      setRuntimeTaskSettings({})
      setTrustedOrcaHooks({})
      // The form and its other sheets stay open for the reconnect.
      closeOrcaYamlTrustPrompt()
      setTaskStateHydrated(false)
      setTasksSupportState({ kind: 'unknown', client: null })
      closeBoardPickers()
      setProjectRepoNotInOrca(null)
      setShowCreateTargetPicker(false)
      setLinearStatusPickerItem(null)
      setPendingHostedMerge(null)
      setPendingHostedStateChange(null)
      setMergeMethodTaskItem(null)
      applyKeptView(readKeptTaskHydration(queryClient, hostId))
      return
    }

    let stale = false
    setTaskStateHydrated(false)
    setTasksSupportState({ kind: 'unknown', client })
    closeBoardPickers()
    setProjectRepoNotInOrca(null)
    setShowCreateTargetPicker(false)
    setLinearStatusPickerItem(null)
    setPendingHostedMerge(null)
    setPendingHostedStateChange(null)
    setMergeMethodTaskItem(null)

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
        applyKeptJira(kept.jira)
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
        closeBoardPickers()
        setActionItem(null)
        closeProjectRow()
        setProjectRepoNotInOrca(null)
        setShowCreateTask(false)
        setShowCreateTargetPicker(false)
        setLinearStatusPickerItem(null)
        setPendingHostedMerge(null)
        setPendingHostedStateChange(null)
        setMergeMethodTaskItem(null)
        closeWorkspaceCreation()
        setTaskStateHydrated(false)
        return
      }
      setTasksSupportState({ kind: 'supported', client })
      setError('')
      // Jira is advisory and must not delay the other providers.
      const jiraRequestId = ++jiraStatusRequestIdRef.current
      const recoveryBinding = jiraAccountBindingRef.current
      const pendingJira = recoveryBinding?.pending
      void readTaskJiraStatus(queryClient, hostId, client)
        .then((connection) => {
          if (stale || jiraStatusRequestIdRef.current !== jiraRequestId) {
            return
          }
          const activeBinding = jiraAccountBindingRef.current
          if (
            pendingJira &&
            activeBinding === recoveryBinding &&
            activeBinding.pending === pendingJira &&
            isJiraLoginUsable(connection, pendingJira)
          ) {
            jiraAccountBindingRef.current = null
            setShowJiraConnect(false)
            setJiraConnection((current) => replaceEqualDeep(current, connection))
            return
          }
          // Unchanged keeps its identity, so the list read it feeds is not restarted.
          setJiraConnection((current) =>
            replaceEqualDeep(
              current,
              activeBinding
                ? withJiraOpeningSelection(connection, activeBinding.openingSelection)
                : current.sitePicked
                  ? reconcileJiraConnection(current, connection)
                  : connection
            )
          )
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

    void hydrateTaskState().catch(async (err) => {
      if ((await failedWithConnection(client)) || stale) {
        return
      }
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

  return {
    ...model,
    retryTasksHydration: () => setHydrationAttempt((attempt) => attempt + 1)
  }
}

export type RuntimeHydrationModel = ReturnType<typeof useMobileTasksRuntimeHydration>
