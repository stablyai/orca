import type { TaskPageGroups } from './task-page-groups'
import { appStoreActions } from '@/store/actions'
import { useEffect } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useTaskPagePreflightRetry } from './use-task-page-preflight-retry'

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
    | 'githubListing'
    | 'matterList'
  >
) {
  const { activeModal } = groups.taskPage
  const {
    linearStatusContextKey,
    preflightStatusLoading,
    expectedPreflightContextKey,
    jiraStatusContextKey,
    matterStatusContextKey,
    providerRuntimeContextKey,
    linearStatusReady,
    jiraStatusReady,
    matterStatusReady
  } = groups.providerStatus
  const { taskSource } = groups.sourceState
  const { tasksRefreshing, tasksFiltering } = groups.githubLoad
  const { dialogWorkItem } = groups.codeHostDetail
  const { newIssueOpen } = groups.newGitHubIssue
  const { selectedJiraIssue } = groups.jiraDetail
  const { closeTaskDetailPage } = groups.detailPage
  const { selectedLinearIssue } = groups.linearDetail
  const { newLinearIssueOpen } = groups.newLinearIssue
  const { newJiraIssueOpen } = groups.newJiraIssue
  const { githubListPending } = groups.githubListing
  const { selectedIssueId: selectedMatterIssueId, setSelectedIssueId: setSelectedMatterIssueId } =
    groups.matterList
  const {
    closeTaskPage,
    checkLinearConnection,
    refreshPreflightStatus,
    checkJiraConnection,
    checkMatterConnection
  } = appStoreActions
  const githubTasksBusy = githubListPending || tasksRefreshing || tasksFiltering
  // GitHub, Linear and Matter details replace the list in-page; the Jira detail is a Sheet that owns Esc.
  const detailPageOpen =
    (taskSource === 'github' && Boolean(dialogWorkItem)) ||
    (taskSource === 'linear' && Boolean(selectedLinearIssue)) ||
    (taskSource === 'matter' && Boolean(selectedMatterIssueId))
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
        if (taskSource === 'matter') {
          setSelectedMatterIssueId(null)
        } else {
          closeTaskDetailPage()
        }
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
    newIssueOpen,
    newLinearIssueOpen,
    newJiraIssueOpen,
    selectedJiraIssue,
    selectedMatterIssueId,
    setSelectedMatterIssueId,
    taskSource
  ])
  useEffect(() => {
    // The host owns freshness. Reopening Tasks can pick up an external install or sign-in.
    void refreshPreflightStatus()
  }, [expectedPreflightContextKey, refreshPreflightStatus])
  useTaskPagePreflightRetry(
    groups.sourceHosts.taskSourceHostAvailability,
    groups.taskHosts.runtimeTaskSourceHostIds,
    preflightStatusLoading,
    refreshPreflightStatus,
    groups.taskHosts.retryRuntimePreflight
  )
  useEffect(() => {
    if (!linearStatusReady) {
      void checkLinearConnection()
    }
    if (!jiraStatusReady) {
      void checkJiraConnection()
    }
    if (!matterStatusReady) {
      void checkMatterConnection(providerRuntimeContextKey)
    }
  }, [
    checkJiraConnection,
    checkLinearConnection,
    checkMatterConnection,
    jiraStatusContextKey,
    jiraStatusReady,
    linearStatusContextKey,
    linearStatusReady,
    matterStatusContextKey,
    matterStatusReady,
    providerRuntimeContextKey
  ])

  return { githubTasksBusy }
}
