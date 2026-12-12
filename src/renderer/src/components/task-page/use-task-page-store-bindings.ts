import { useTranslation } from 'react-i18next'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStore } from '@/store/index'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { localPreflightContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { getLocalPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import {
  getProviderRuntimeContextKey,
  isEnvironmentRuntimeContextKey
} from '@/runtime/hosts/observations/provider-runtime-context'
import { useRef } from 'react'
import { getScreenSubmitShortcutLabel } from '@/lib/keyboard/screen-submit-shortcut'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { appStoreActions } from '@/store/actions'

export function useTaskPageStoreBindings() {
  useTranslation()
  const settings = useAppStore((s) => s.settings)
  const persistedUIReady = useAppStore((s) => s.persistedUIReady)
  const taskResumeState = useAppStore((s) => s.taskResumeState)
  const setTaskResumeState = appStoreActions.setTaskResumeState
  const pageData = useAppStore((s) => s.taskPageData)
  const openTaskPage = appStoreActions.openTaskPage
  const closeTaskPage = appStoreActions.closeTaskPage
  const activeModal = useAppStore((s) => s.activeModal)
  const repos = useAppStore((s) => s.repos)
  const sshConnectionStates = useAppStore((s) => s.sshConnectionStates)
  const sshTargetLabels = useAppStore((s) => s.sshTargetLabels)
  const runtimeEnvironments = useAppStore((s) => s.runtimeEnvironments)
  const runtimeStatusByEnvironmentId = useRuntimeStatusByEnvironmentId()
  const repoMap = useRepoMap()
  const allWorktrees = useAllWorktrees()
  const openModal = appStoreActions.openModal
  const updateSettings = appStoreActions.updateSettings
  const fetchWorkItemsAcrossRepos = appStoreActions.fetchWorkItemsAcrossRepos
  const fetchPRChecks = appStoreActions.fetchPRChecks
  const getCachedWorkItems = appStoreActions.getCachedWorkItems
  const setIssueSourcePreference = appStoreActions.setIssueSourcePreference
  // Eviction alone cannot restart fetch because its dependencies exclude workItemsCache.
  const workItemsInvalidationNonce = useAppStore((s) => s.workItemsInvalidationNonce)
  const linearStatus = useAppStore((s) => s.linearStatus)
  const linearStatusChecked = useAppStore((s) => s.linearStatusChecked)
  const linearStatusContextKey = useAppStore((s) => s.linearStatusContextKey)
  const preflightStatus = useAppStore((s) => s.preflightStatus)
  const preflightStatusChecked = useAppStore((s) => s.preflightStatusChecked)
  const preflightStatusContextKey = useAppStore((s) => s.preflightStatusContextKey)
  const preflightStatusLoading = useAppStore((s) => s.preflightStatusLoading)
  const selectLinearWorkspace = appStoreActions.selectLinearWorkspace
  const searchLinearIssues = appStoreActions.searchLinearIssues
  const listLinearIssues = appStoreActions.listLinearIssues
  const folderWorkspaces = useAppStore((s) => selectFolderWorkspaces(s))
  const invalidateLinearIssueLists = appStoreActions.invalidateLinearIssueLists
  const getCachedLinearIssues = appStoreActions.getCachedLinearIssues
  const fetchLinearIssue = appStoreActions.fetchLinearIssue
  const refreshLinearIssue = appStoreActions.refreshLinearIssue
  const getCachedLinearTeams = appStoreActions.getCachedLinearTeams
  const listLinearTeams = appStoreActions.listLinearTeams
  const getCachedLinearProjects = appStoreActions.getCachedLinearProjects
  const listLinearProjectsFromStore = appStoreActions.listLinearProjects
  const fetchLinearProject = appStoreActions.fetchLinearProject
  const listLinearProjectIssues = appStoreActions.listLinearProjectIssues
  const getCachedLinearCustomViews = appStoreActions.getCachedLinearCustomViews
  const listLinearCustomViews = appStoreActions.listLinearCustomViews
  const fetchLinearCustomView = appStoreActions.fetchLinearCustomView
  const listLinearCustomViewIssues = appStoreActions.listLinearCustomViewIssues
  const listLinearCustomViewProjects = appStoreActions.listLinearCustomViewProjects
  const patchLinearIssue = appStoreActions.patchLinearIssue
  const checkLinearConnection = appStoreActions.checkLinearConnection
  const refreshPreflightStatus = appStoreActions.refreshPreflightStatus
  const expectedPreflightContextKey = useAppStore((s) =>
    localPreflightContextKey(getLocalPreflightContext(s))
  )
  const jiraStatus = useAppStore((s) => s.jiraStatus)
  const jiraStatusChecked = useAppStore((s) => s.jiraStatusChecked)
  const jiraStatusContextKey = useAppStore((s) => s.jiraStatusContextKey)
  const selectJiraSite = appStoreActions.selectJiraSite
  const searchJiraIssues = appStoreActions.searchJiraIssues
  const listJiraIssues = appStoreActions.listJiraIssues
  const checkJiraConnection = appStoreActions.checkJiraConnection
  const providerRuntimeContextKey = getProviderRuntimeContextKey(settings)
  const providerRuntimeContextKeyRef = useRef(providerRuntimeContextKey)
  // Submit handlers must fence against the current provider context immediately.
  // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
  providerRuntimeContextKeyRef.current = providerRuntimeContextKey
  const linearStatusCurrent = linearStatusContextKey === providerRuntimeContextKey
  const jiraStatusCurrent = jiraStatusContextKey === providerRuntimeContextKey
  const preflightStatusCurrent = preflightStatusContextKey === expectedPreflightContextKey
  // Why: the shared preflight follows the focused host; only a local one answers for desktop-owned repos.
  const preflightDescribesDesktop = !isEnvironmentRuntimeContextKey(expectedPreflightContextKey)
  const linearStatusReady = linearStatusCurrent && linearStatusChecked
  const jiraStatusReady = jiraStatusCurrent && jiraStatusChecked
  const linearConnected = linearStatusCurrent && linearStatus.connected
  const jiraConnected = jiraStatusCurrent && jiraStatus.connected
  const submitShortcutLabel = getScreenSubmitShortcutLabel()
  return {
    settings,
    persistedUIReady,
    taskResumeState,
    setTaskResumeState,
    pageData,
    openTaskPage,
    closeTaskPage,
    activeModal,
    repos,
    sshConnectionStates,
    sshTargetLabels,
    runtimeEnvironments,
    runtimeStatusByEnvironmentId,
    repoMap,
    allWorktrees,
    openModal,
    updateSettings,
    fetchWorkItemsAcrossRepos,
    fetchPRChecks,
    getCachedWorkItems,
    setIssueSourcePreference,
    workItemsInvalidationNonce,
    linearStatus,
    linearStatusChecked,
    linearStatusContextKey,
    preflightStatus,
    preflightStatusChecked,
    preflightStatusContextKey,
    preflightStatusLoading,
    selectLinearWorkspace,
    searchLinearIssues,
    listLinearIssues,
    folderWorkspaces,
    invalidateLinearIssueLists,
    getCachedLinearIssues,
    fetchLinearIssue,
    refreshLinearIssue,
    getCachedLinearTeams,
    listLinearTeams,
    getCachedLinearProjects,
    listLinearProjectsFromStore,
    fetchLinearProject,
    listLinearProjectIssues,
    getCachedLinearCustomViews,
    listLinearCustomViews,
    fetchLinearCustomView,
    listLinearCustomViewIssues,
    listLinearCustomViewProjects,
    patchLinearIssue,
    checkLinearConnection,
    refreshPreflightStatus,
    expectedPreflightContextKey,
    jiraStatus,
    jiraStatusChecked,
    jiraStatusContextKey,
    selectJiraSite,
    searchJiraIssues,
    listJiraIssues,
    checkJiraConnection,
    providerRuntimeContextKey,
    providerRuntimeContextKeyRef,
    linearStatusCurrent,
    jiraStatusCurrent,
    preflightStatusCurrent,
    preflightDescribesDesktop,
    linearStatusReady,
    jiraStatusReady,
    linearConnected,
    jiraConnected,
    submitShortcutLabel
  }
}
export type TaskPageStoreBindingsModel = ReturnType<typeof useTaskPageStoreBindings>
