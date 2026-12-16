import { useCallback } from 'react'
import {
  filterEnabledTuiAgents,
  isTuiAgentEnabled
} from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import { useWorktreeMap } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import {
  automationFolderWorktreeForRow,
  automationRepoForRow,
  automationWorktreeForRow,
  type AutomationListRow
} from './listing/automation-list-row-identity'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { appStoreActions } from '@/store/actions'

const AGENTS = getAgentCatalog().map((agent) => agent.id)

/** Store-backed values shared by the page's state and action hooks. */
export function useAutomationsPageStoreState() {
  const repos = useAppStoreKey('repos')
  const projectGroups = useAppStoreKey('projectGroups')
  const projectHostSetups = useAppStoreKey('projectHostSetups')
  const worktreesByRepo = useAppStore((s) => selectWorktreesByRepo(s))
  const folderWorkspaces = useAppStore((s) => selectFolderWorkspaces(s))
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const fetchWorktrees = appStoreActions.fetchWorktrees
  const fetchRuntimeEnvironmentRepos = appStoreActions.fetchRuntimeEnvironmentRepos
  const fetchAllWorktrees = appStoreActions.fetchAllWorktrees
  const startupWorktreeRefreshCompleted = useAppStoreKey('startupWorktreeRefreshCompleted')
  const updateSettings = appStoreActions.updateSettings
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const closeAutomationsPage = appStoreActions.closeAutomationsPage
  const activeModal = useAppStoreKey('activeModal')
  const sshConnectionStates = useAppStoreKey('sshConnectionStates')
  const sshStateByEnvironment = useAppStoreKey('sshStateByEnvironment')
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeStatusByEnvironmentId = useRuntimeStatusByEnvironmentId()
  const settings = useAppStoreKey('settings')
  const selectedId = useAppStoreKey('selectedAutomationId')
  const setSelectedId = appStoreActions.setSelectedAutomationId
  const pendingAutomationRunNavigation = useAppStoreKey('pendingAutomationRunNavigation')
  const setPendingAutomationRunNavigation = appStoreActions.setPendingAutomationRunNavigation
  const repoMap = useRepoMap()
  const worktreeMap = useWorktreeMap()
  const repoForRow = useCallback(
    (row: AutomationListRow): Repo | undefined => automationRepoForRow(row, repos),
    [repos]
  )
  const worktreeForRow = useCallback(
    (
      row: AutomationListRow,
      repo: Repo | undefined,
      workspaceId: string | null | undefined = row.automation.workspaceId
    ): Worktree | undefined =>
      automationFolderWorktreeForRow(row, folderWorkspaces, workspaceId, {
        repos,
        projectGroups
      }) ?? automationWorktreeForRow(row, worktreesByRepo, repo, repos, workspaceId),
    [folderWorkspaces, projectGroups, repos, worktreesByRepo]
  )
  const enabledAgents = filterEnabledTuiAgents(AGENTS, settings?.disabledTuiAgents)
  const defaultAgent =
    settings?.defaultTuiAgent &&
    settings.defaultTuiAgent !== 'blank' &&
    isTuiAgentEnabled(settings.defaultTuiAgent, settings.disabledTuiAgents)
      ? settings.defaultTuiAgent
      : (enabledAgents[0] ?? AGENTS[0])

  return {
    repos,
    projectGroups,
    projectHostSetups,
    worktreesByRepo,
    activeWorktreeId,
    fetchWorktrees,
    fetchRuntimeEnvironmentRepos,
    fetchAllWorktrees,
    startupWorktreeRefreshCompleted,
    updateSettings,
    openSettingsPage,
    openSettingsTarget,
    closeAutomationsPage,
    activeModal,
    sshConnectionStates,
    sshStateByEnvironment,
    sshTargetLabels,
    runtimeEnvironments,
    runtimeStatusByEnvironmentId,
    settings,
    selectedId,
    setSelectedId,
    pendingAutomationRunNavigation,
    setPendingAutomationRunNavigation,
    repoMap,
    worktreeMap,
    repoForRow,
    worktreeForRow,
    defaultAgent
  }
}

export type AutomationsPageStoreState = ReturnType<typeof useAutomationsPageStoreState>
