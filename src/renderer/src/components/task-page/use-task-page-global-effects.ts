import type { TaskPageGroups } from './task-page-groups'
import { appStoreActions } from '@/store/actions'
import { useEffect } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTaskPagePreflightRetry } from './use-task-page-preflight-retry'
import { useDismissTaskPageOverlaysWhenHidden } from '../use-dismiss-task-page-overlays'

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

export function useTaskPageGlobalEffects(
  groups: Pick<
    TaskPageGroups,
    | 'taskPage'
    | 'providerStatus'
    | 'sourceState'
    | 'taskHosts'
    | 'sourceHosts'
    | 'githubLoad'
    | 'codeHostDetail'
    | 'newGitHubIssue'
    | 'jiraDetail'
    | 'detailPage'
    | 'linearDetail'
    | 'newLinearIssue'
    | 'newJiraIssue'
    | 'newLinearProject'
    | 'connectDialogs'
    | 'githubListing'
  >
) {
  const { activeModal } = groups.taskPage
  const {
    linearStatusContextKey,
    preflightStatusLoading,
    expectedPreflightContextKey,
    jiraStatusContextKey,
    providerRuntimeContextKey,
    linearStatusReady,
    jiraStatusReady
  } = groups.providerStatus
  const { taskSource } = groups.sourceState
  const { tasksRefreshing, tasksFiltering } = groups.githubLoad
  const { dialogWorkItem } = groups.codeHostDetail
  const { newIssueOpen, setNewIssueOpen } = groups.newGitHubIssue
  const { selectedJiraIssue } = groups.jiraDetail
  const { closeTaskDetailPage } = groups.detailPage
  const { selectedLinearIssue } = groups.linearDetail
  const { newLinearIssueOpen, setNewLinearIssueOpen } = groups.newLinearIssue
  const { newJiraIssueOpen, setNewJiraIssueOpen, setNewJiraIssueProjectComboboxOpen } =
    groups.newJiraIssue
  const { setNewLinearProjectOpen } = groups.newLinearProject
  const { setLinearConnectOpen, setJiraConnectOpen } = groups.connectDialogs
  const { githubListPending } = groups.githubListing
  const { closeTaskPage, checkLinearConnection, refreshPreflightStatus, checkJiraConnection } =
    appStoreActions
  const isTasksActive = useAppStoreKey('activeView') === 'tasks'
  const githubTasksBusy = githubListPending || tasksRefreshing || tasksFiltering
  // GitHub and Linear details replace the list in-page; the Jira detail is a Sheet that owns Esc.
  const detailPageOpen =
    (taskSource === 'github' && Boolean(dialogWorkItem)) ||
    (taskSource === 'linear' && Boolean(selectedLinearIssue))
  useDismissTaskPageOverlaysWhenHidden({
    setNewIssueOpen,
    setNewLinearIssueOpen,
    setNewLinearProjectOpen,
    setNewJiraIssueOpen,
    setNewJiraIssueProjectComboboxOpen,
    setLinearConnectOpen,
    setJiraConnectOpen
  })
  useEffect(() => {
    if (!isTasksActive) {
      return
    }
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
    let fieldEscape: KeyboardEvent | null = null
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || isImeOwnedKeyboardEvent(event)) {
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
        // Why: blurring here in capture would commit an edit before the field can cancel it.
        fieldEscape = event
        return
      }
      event.preventDefault()
      closeTaskPage()
    }
    const blurUnhandledField = (event: KeyboardEvent): void => {
      if (event !== fieldEscape) {
        return
      }
      fieldEscape = null
      if (!event.defaultPrevented && !event.isComposing && event.target instanceof HTMLElement) {
        event.preventDefault()
        event.target.blur()
      }
    }
    addAppKeyListener('keydown', onKeyDown)
    // Why: document runs after React fields and before window owners that skip a handled Escape.
    document.addEventListener('keydown', blurUnhandledField)
    return () => {
      removeAppKeyListener('keydown', onKeyDown)
      document.removeEventListener('keydown', blurUnhandledField)
    }
  }, [
    activeModal,
    closeTaskDetailPage,
    closeTaskPage,
    detailPageOpen,
    isTasksActive,
    newIssueOpen,
    newLinearIssueOpen,
    newJiraIssueOpen,
    selectedJiraIssue
  ])
  useEffect(() => {
    if (!isTasksActive) {
      return
    }
    // The host owns freshness. Reopening Tasks can pick up an external install or sign-in.
    void refreshPreflightStatus()
  }, [expectedPreflightContextKey, isTasksActive, refreshPreflightStatus])
  useTaskPagePreflightRetry(
    isTasksActive ? groups.sourceHosts.taskSourceHostAvailability : [],
    isTasksActive ? groups.taskHosts.runtimeTaskSourceHostIds : [],
    preflightStatusLoading,
    refreshPreflightStatus,
    groups.taskHosts.retryRuntimePreflight
  )
  useEffect(() => {
    if (!isTasksActive) {
      return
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
    jiraStatusContextKey,
    jiraStatusReady,
    linearStatusContextKey,
    linearStatusReady,
    isTasksActive,
    providerRuntimeContextKey
  ])

  return { githubTasksBusy }
}
