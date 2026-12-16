import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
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
  useUiLanguageRevision()
  const settings = useAppStoreKey('settings')
  const persistedUIReady = useAppStoreKey('persistedUIReady')
  const taskResumeState = useAppStoreKey('taskResumeState')
  const setTaskResumeState = appStoreActions.setTaskResumeState
  const pageData = useAppStoreKey('taskPageData')
  const openTaskPage = appStoreActions.openTaskPage
  const closeTaskPage = appStoreActions.closeTaskPage
  const activeModal = useAppStoreKey('activeModal')
  const repos = useAppStoreKey('repos')
  const sshConnectionStates = useAppStoreKey('sshConnectionStates')
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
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
  const workItemsInvalidationNonce = useAppStoreKey('workItemsInvalidationNonce')
  const linearStatus = useAppStoreKey('linearStatus')
  const linearStatusChecked = useAppStoreKey('linearStatusChecked')
  const linearStatusContextKey = useAppStoreKey('linearStatusContextKey')
  const preflightStatus = useAppStoreKey('preflightStatus')
  const preflightStatusChecked = useAppStoreKey('preflightStatusChecked')
  const preflightStatusContextKey = useAppStoreKey('preflightStatusContextKey')
  const preflightStatusLoading = useAppStoreKey('preflightStatusLoading')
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
  const jiraStatus = useAppStoreKey('jiraStatus')
  const jiraStatusChecked = useAppStoreKey('jiraStatusChecked')
  const jiraStatusContextKey = useAppStoreKey('jiraStatusContextKey')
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
