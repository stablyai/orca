import type { TaskPageJiraSummaryGenerationModel } from './jira/creation/use-task-page-jira-summary-generation'
import { useEffect } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import {
  selectProviderPreflightRefreshTargets,
  claimProviderPreflightForcedRefreshes
} from './task-page-preflight-recheck'
import { isWslPreflightContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'

// A forced check is expensive; remember when each target ran so reopening cannot repeat it.
const forcedProviderPreflightAttempts = new Map<string, number>()

function isTextEntryTarget(target: HTMLElement): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable
  )
}

// Why: Esc on a focused control outside Tasks (e.g. a sidebar note button) must not leave the task page.
function isTaskPageEscapeTarget(target: HTMLElement): boolean {
  return (
    target === document.body ||
    target === document.documentElement ||
    target.closest('[data-task-page]') !== null
  )
}

export function useTaskPageGlobalEffects(model: TaskPageJiraSummaryGenerationModel) {
  const {
    closeTaskPage,
    closeTaskDetailPage,
    taskSource,
    activeModal,
    linearStatusContextKey,
    preflightStatus,
    preflightStatusChecked,
    preflightStatusContextKey,
    preflightStatusError,
    preflightDescribesDesktop,
    runtimePreflightStatusByHostId,
    refreshRuntimePreflightHosts,
    checkLinearConnection,
    refreshPreflightStatus,
    expectedPreflightContextKey,
    selectedReposKey,
    taskSourceRepoContexts,
    jiraStatusContextKey,
    checkJiraConnection,
    providerRuntimeContextKey,
    preflightStatusCurrent,
    linearStatusReady,
    jiraStatusReady,
    githubListPending,
    tasksRefreshing,
    tasksFiltering,
    dialogWorkItem,
    newIssueOpen,
    selectedLinearIssue,
    selectedJiraIssue,
    newLinearIssueOpen,
    newJiraIssueOpen
  } = model
  const githubTasksBusy = githubListPending || tasksRefreshing || tasksFiltering
  // GitHub and Linear details replace the list in-page; the Jira detail is a Sheet that owns Esc.
  const detailPageOpen =
    (taskSource === 'github' && Boolean(dialogWorkItem)) ||
    (taskSource === 'linear' && Boolean(selectedLinearIssue))
  useEffect(() => {
    // Why: when a modal is open, let it own Esc dismissal.
    if (
      selectedJiraIssue ||
      newIssueOpen ||
      newLinearIssueOpen ||
      newJiraIssueOpen ||
      activeModal !== 'none'
    ) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') {
        return
      }
      const target = event.target
      if (!(target instanceof HTMLElement) || !isTaskPageEscapeTarget(target)) {
        return
      }

      if (detailPageOpen) {
        // Why: fields (reply, description, mentions) and overlays on the detail own Esc; the
        // router runs first in capture, so blurring here would also trigger their cancel.
        if (event.defaultPrevented || isTextEntryTarget(target) || hasVisibleOverlay()) {
          return
        }
        event.preventDefault()
        closeTaskDetailPage()
        return
      }

      // Why: open menus/popovers/selects own Esc; capture-phase leave would steal it from Radix.
      if (hasVisibleOverlay()) {
        return
      }

      // Esc first blurs input; leave the page only when focus is outside one.
      if (isTextEntryTarget(target)) {
        event.preventDefault()
        target.blur()
        return
      }
      event.preventDefault()
      closeTaskPage()
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [
    activeModal,
    closeTaskDetailPage,
    closeTaskPage,
    detailPageOpen,
    newIssueOpen,
    newLinearIssueOpen,
    newJiraIssueOpen,
    selectedJiraIssue
  ])
  useEffect(() => {
    if (!preflightStatusCurrent || !preflightStatusChecked) {
      void refreshPreflightStatus()
    }
    const refreshContext = `${expectedPreflightContextKey}|${selectedReposKey}|${taskSource}`
    const targets = selectProviderPreflightRefreshTargets({
      taskSource,
      contexts: taskSourceRepoContexts,
      preflightStatus,
      preflightStatusChecked,
      preflightStatusCurrent,
      preflightDescribesDesktop,
      desktopPreflightFailed: preflightStatusError !== null,
      runtimePreflightStatusByHostId
    })
    // Keep each attempt while its host is temporarily unchecked; otherwise the force repeats forever.
    const forced = claimProviderPreflightForcedRefreshes({
      targets,
      attempts: forcedProviderPreflightAttempts,
      attemptScope: refreshContext,
      desktopIsWsl: isWslPreflightContextKey(expectedPreflightContextKey)
    })
    if (forced.desktop) {
      void refreshPreflightStatus({ force: true })
    }
    if (forced.runtimeHostIds.length > 0) {
      void refreshRuntimePreflightHosts(forced.runtimeHostIds)
    }
    if (!linearStatusReady) {
      void checkLinearConnection()
    }
    if (!jiraStatusReady) {
      void checkJiraConnection()
    }
  }, [
    checkJiraConnection,
    checkLinearConnection,
    expectedPreflightContextKey,
    jiraStatusContextKey,
    jiraStatusReady,
    linearStatusContextKey,
    linearStatusReady,
    preflightDescribesDesktop,
    preflightStatus,
    providerRuntimeContextKey,
    preflightStatusContextKey,
    preflightStatusChecked,
    preflightStatusCurrent,
    preflightStatusError,
    refreshPreflightStatus,
    refreshRuntimePreflightHosts,
    runtimePreflightStatusByHostId,
    selectedReposKey,
    taskSource,
    taskSourceRepoContexts
  ])

  const nextModel = model as typeof model & {
    githubTasksBusy: typeof githubTasksBusy
  }
  nextModel.githubTasksBusy = githubTasksBusy
  return nextModel
}
export type TaskPageGlobalEffectsModel = ReturnType<typeof useTaskPageGlobalEffects>
