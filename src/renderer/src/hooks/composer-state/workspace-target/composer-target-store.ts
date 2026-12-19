import { useMemo } from 'react'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { getNewWorkspaceDialogEligibleRepos } from '../../../../../shared/new-workspace/new-workspace-dialog-repo'
import { resolveComposerSeedRepoId } from '@/lib/workspace/creation/new-workspace-composer-repo'
import { findProjectWindowRepo } from '@/lib/workspace/creation/project-window-create-target'
import { useCurrentWindowProjectClaim } from '@/lib/workspace/ownership/window-ownership-client'
import { getHeaderCreateWorkspaceTarget } from '@/components/sidebar/worktree-list/rows/header-create-workspace-target'
import { buildExecutionHostRegistry } from '../../../../../shared/execution-host/execution-host-registry'
import { normalizeDefaultWorktreeHostId } from '../../../../../shared/execution-host/default-worktree-host'
import { indexExecutionHostsById } from '../../../../../shared/execution-host/managed-orcad-execution-host'
import { executionHostRouteId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-direct-copies'
import { getHostDisplayLabelOverrides } from '../../../../../shared/execution-host/host-setting-overrides'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { WorkspaceStatus } from '../../../../../shared/worktree/types'
import type { WorkspaceSource as WorkspaceCreateTelemetrySource } from '../../../../../shared/workspace/creation/workspace-source'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import type { ComposerDecisions } from '../composer-decisions'
import type { WorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { selectAllKnownWorkspaceStatuses } from '@/store/workspaces/status/host-workspace-status-columns'
import { appStoreActions } from '@/store/actions'

export type ComposerStateInput = {
  initialRepoId?: string
  initialEphemeralVmRecipeId?: string
  initialProjectGroupId?: string
  initialName?: string
  initialNote?: string
  initialPrompt?: string
  initialLinkedWorkItem?: LinkedWorkItemSummary | null
  initialGitHubWorkItem?: GitHubWorkItem | null
  initialGitLabWorkItem?: GitLabWorkItem | null
  initialTaskSourceContext?: TaskSourceContext | null
  initialWorkspaceTarget?: WorkspaceCreationTargetHint | null
  initialWorkspaceStatus?: WorkspaceStatus
  initialBaseBranch?: string
  initialParentWorktreeId?: string
  persistDraft: boolean
  onCreated?: () => void
  isSubmissionCancelled?: () => boolean
  repoIdOverride?: string
  onRepoIdOverrideChange?: (value: string) => void
  telemetrySource?: WorkspaceCreateTelemetrySource
  enableIssueAutomation?: boolean
}

const NEVER_CANCEL_COMPOSER_SUBMIT = (): boolean => false

const COMPOSER_TARGET_ACTIONS = {
  setNewWorkspaceDraft: appStoreActions.setNewWorkspaceDraft,
  clearNewWorkspaceDraft: appStoreActions.clearNewWorkspaceDraft,
  updateRepo: appStoreActions.updateRepo,
  createFolderWorkspace: appStoreActions.createFolderWorkspace,
  closeModal: appStoreActions.closeModal,
  openSettingsPage: appStoreActions.openSettingsPage,
  openSettingsTarget: appStoreActions.openSettingsTarget,
  setActiveRuntimeEnvironmentPreference: appStoreActions.setActiveRuntimeEnvironmentPreference,
  prefetchWorktreeCreateBase: appStoreActions.prefetchWorktreeCreateBase,
  prefetchWorkItems: appStoreActions.prefetchWorkItems,
  fetchSparsePresets: appStoreActions.fetchSparsePresets
}

export function useComposerTargetStore(options: ComposerStateInput, decisions: ComposerDecisions) {
  const {
    initialRepoId,
    initialEphemeralVmRecipeId,
    initialName = '',
    initialPrompt = '',
    initialNote = '',
    initialLinkedWorkItem = null,
    initialGitHubWorkItem = null,
    initialGitLabWorkItem = null,
    initialTaskSourceContext = null,
    initialWorkspaceTarget = null,
    initialWorkspaceStatus,
    initialBaseBranch,
    initialParentWorktreeId,
    persistDraft,
    onCreated,
    isSubmissionCancelled = NEVER_CANCEL_COMPOSER_SUBMIT,
    repoIdOverride,
    onRepoIdOverrideChange,
    telemetrySource,
    enableIssueAutomation = true,
    initialProjectGroupId
  } = options

  const actions = COMPOSER_TARGET_ACTIONS

  const {
    setNewWorkspaceDraft,
    clearNewWorkspaceDraft,
    updateRepo,
    createFolderWorkspace,
    closeModal,
    openSettingsPage,
    openSettingsTarget,
    setActiveRuntimeEnvironmentPreference,
    prefetchWorktreeCreateBase,
    prefetchWorkItems,
    fetchSparsePresets
  } = actions

  const repos = useAppStoreKey('repos')

  const projects = useAppStoreKey('projects')

  const projectGroups = useAppStoreKey('projectGroups')

  const projectHostSetups = useAppStoreKey('projectHostSetups')

  const activeRepoId = useAppStoreKey('activeRepoId')

  const activeWorkspaceExecutionHostId = useAppStoreKey('activeWorkspaceExecutionHostId')

  const settings = useAppStoreKey('settings')

  const rawDefaultWorktreeHostId = normalizeDefaultWorktreeHostId(settings?.defaultWorktreeHostId)

  const newWorkspaceDraft = useAppStoreKey('newWorkspaceDraft')

  const worktreesByRepo = useAppStore((s) => selectWorktreesByRepo(s))

  const sparsePresetsByRepo = useAppStoreKey('sparsePresetsByRepo')

  // Every paired host's columns too, so a host-only lane's + keeps its status; submit scopes it to the target.
  const workspaceStatuses = useAppStore(useShallow(selectAllKnownWorkspaceStatuses))

  const sshConnectionStates = useAppStoreKey('sshConnectionStates')

  const sshTargetLabels = useAppStoreKey('sshTargetLabels')

  const sshConnectedGeneration = useAppStoreKey('sshConnectedGeneration')

  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')

  const runtimeStatusByEnvironmentId = useRuntimeStatusByEnvironmentId()

  const workspaceHostScope = useAppStoreKey('workspaceHostScope')

  const eligibleRepos = useMemo(() => getNewWorkspaceDialogEligibleRepos(repos), [repos])

  const hostOptions = useMemo(
    () =>
      buildExecutionHostRegistry({
        repos,
        settings,
        hostSource: 'configured-only',
        sshTargetLabels,
        sshConnectionStates,
        runtimeEnvironments,
        runtimeStatusByEnvironmentId,
        hostLabelOverrides: getHostDisplayLabelOverrides(settings)
      }),
    [
      repos,
      settings,
      sshConnectionStates,
      sshTargetLabels,
      runtimeEnvironments,
      runtimeStatusByEnvironmentId
    ]
  )

  const actionableHostIds = useMemo(
    () => new Set(hostOptions.map((host) => host.id)),
    [hostOptions]
  )

  const defaultWorktreeHostId = useMemo(() => {
    if (initialEphemeralVmRecipeId || !rawDefaultWorktreeHostId) {
      return null
    }
    // Resolve managed-server aliases so a saved SSH or server id follows the machine's active route;
    // a relayed WSL id keeps its own route (see executionHostRouteId).
    return executionHostRouteId(indexExecutionHostsById(hostOptions), rawDefaultWorktreeHostId)
  }, [hostOptions, initialEphemeralVmRecipeId, rawDefaultWorktreeHostId])

  const projectWindowClaim = useCurrentWindowProjectClaim()
  const effectiveActiveRepoId = projectWindowClaim?.repoId ?? activeRepoId

  const seedActiveRepoId = useMemo(
    () =>
      resolveComposerSeedRepoId(repos, eligibleRepos, effectiveActiveRepoId, runtimeEnvironments),
    [repos, eligibleRepos, effectiveActiveRepoId, runtimeEnvironments]
  )

  const resolvedInitialWorkspaceTarget = useMemo(() => {
    if (initialWorkspaceTarget || initialRepoId || !projectWindowClaim) {
      return initialWorkspaceTarget
    }
    const repo = findProjectWindowRepo(repos, projectWindowClaim)
    if (!repo) {
      return initialWorkspaceTarget
    }
    return (
      getHeaderCreateWorkspaceTarget(repo, repos, projectHostSetups).initialWorkspaceTarget ??
      initialWorkspaceTarget
    )
  }, [initialWorkspaceTarget, initialRepoId, projectWindowClaim, repos, projectHostSetups])

  return {
    initialRepoId,
    initialEphemeralVmRecipeId,
    initialName,
    initialPrompt,
    initialNote,
    initialLinkedWorkItem,
    initialGitHubWorkItem,
    initialGitLabWorkItem,
    initialTaskSourceContext,
    initialWorkspaceTarget: resolvedInitialWorkspaceTarget,
    initialWorkspaceStatus,
    initialBaseBranch,
    initialParentWorktreeId,
    persistDraft,
    onCreated,
    isSubmissionCancelled,
    repoIdOverride,
    onRepoIdOverrideChange,
    telemetrySource,
    enableIssueAutomation,
    initialProjectGroupId,
    decisions,
    actions,
    setNewWorkspaceDraft,
    clearNewWorkspaceDraft,
    updateRepo,
    createFolderWorkspace,
    closeModal,
    openSettingsPage,
    openSettingsTarget,
    setActiveRuntimeEnvironmentPreference,
    prefetchWorktreeCreateBase,
    prefetchWorkItems,
    fetchSparsePresets,
    repos,
    projects,
    projectGroups,
    projectHostSetups,
    activeRepoId,
    activeWorkspaceExecutionHostId,
    defaultWorktreeHostId,
    settings,
    newWorkspaceDraft,
    worktreesByRepo,
    sparsePresetsByRepo,
    workspaceStatuses,
    sshConnectionStates,
    sshTargetLabels,
    sshConnectedGeneration,
    runtimeEnvironments,
    runtimeStatusByEnvironmentId,
    workspaceHostScope,
    eligibleRepos,
    hostOptions,
    actionableHostIds,
    seedActiveRepoId
  }
}
