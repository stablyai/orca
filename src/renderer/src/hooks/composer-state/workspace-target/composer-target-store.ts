import { useMemo, useSyncExternalStore } from 'react'
import {
  relayedWslHostsSnapshot,
  subscribeRelayedWslHosts
} from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import { recomputeOn } from '@/lib/recompute-on'
import { useRuntimeStatusesView } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { getNewWorkspaceDialogEligibleRepos } from '../../../../../shared/new-workspace/new-workspace-dialog-repo'
import { resolveComposerSeedRepoId } from '@/lib/workspace/creation/new-workspace-composer-repo'
import { findProjectWindowRepo } from '@/lib/workspace/creation/project-window-create-target'
import { useCurrentWindowProjectClaim } from '@/lib/workspace/ownership/window-ownership-client'
import { getHeaderCreateWorkspaceTarget } from '@/lib/workspace/creation/header-create-workspace-target'
import {
  buildComposerHosts,
  resolveComposerHostScope
} from '@/lib/workspace/creation/new-workspace-composer-hosts'
import { normalizeDefaultWorktreeHostId } from '../../../../../shared/execution-host/default-worktree-host'
import { indexExecutionHostsById } from '../../../../../shared/execution-host/managed-orcad-execution-host'
import { executionHostRouteId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-direct-copies'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { WorkspaceStatus } from '../../../../../shared/worktree/types'
import type { WorkspaceSource as WorkspaceCreateTelemetrySource } from '../../../../../shared/workspace/creation/workspace-source'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import type { WorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'
import { selectAllKnownWorkspaceStatuses } from '@/store/workspaces/status/host-workspace-status-columns'
import { appStoreActions } from '@/store/actions'
import type { ComposerChoices } from '../composer-choices'
import { useComposerProjectOptions, useStartPageProjects } from './use-composer-project-options'

/** 'parent-branch' yields to the project default on the same branch; 'chosen' is kept as is. */
export type BaseBranchStartPoint = 'parent-branch' | 'chosen'

/** Why the form is done: its workspace is on its way or there, or one that exists answers it. On the start
 *  page `sending` comes first where what was sent can still fail, then `created` or `unsent`. */
export type ComposerSubmitOutcome = 'creating' | 'created' | 'elsewhere' | 'sending' | 'unsent'

export type ComposerStateInput = {
  preferRecentProject?: boolean
  initialRepoId?: string
  /** A saved workspace draft chose a host before it chose a project. */
  awaitingProjectChoice?: boolean
  initialEphemeralVmRecipeId?: string
  initialProjectGroupId?: string
  initialName?: string
  initialNote?: string
  initialNoteIsAuto?: boolean
  initialLinkedWorkItem?: LinkedWorkItemSummary | null
  initialGitHubWorkItem?: GitHubWorkItem | null
  initialTaskSourceContext?: TaskSourceContext | null
  initialWorkspaceTarget?: WorkspaceCreationTargetHint | null
  initialWorkspaceStatus?: WorkspaceStatus
  initialBaseBranch?: string
  initialBaseBranchStartPoint?: BaseBranchStartPoint
  initialParentWorktreeId?: string
  /** A saved draft's own choices, which stand in for the form's defaults. */
  initialChoices?: ComposerChoices
  /** The form stays open after a create, so its Run setup answer outlives a new look at the script. */
  preparingWorkspace?: boolean
  keepsSetupChoice?: boolean
  onCreated?: (outcome: ComposerSubmitOutcome) => void
  isSubmissionCancelled?: () => boolean
  /** Set by the start page, which can be left while it creates; the dialog holds the view until then. */
  isInFront?: () => boolean
  /** Set by the start page too, whose picks of repos are its own. */
  draftScopeKey?: string
  telemetrySource?: WorkspaceCreateTelemetrySource
  enableIssueAutomation?: boolean
}

const NEVER_CANCEL_COMPOSER_SUBMIT = (): boolean => false

const COMPOSER_TARGET_ACTIONS = {
  createFolderWorkspace: appStoreActions.createFolderWorkspace,
  closeModal: appStoreActions.closeModal,
  openSettingsPage: appStoreActions.openSettingsPage,
  openSettingsTarget: appStoreActions.openSettingsTarget,
  setActiveRuntimeEnvironmentPreference: appStoreActions.setActiveRuntimeEnvironmentPreference,
  prefetchWorktreeCreateBase: appStoreActions.prefetchWorktreeCreateBase,
  prefetchWorkItems: appStoreActions.prefetchWorkItems
}

export function useComposerTargetStore(options: ComposerStateInput) {
  const {
    initialRepoId,
    initialEphemeralVmRecipeId,
    initialName = '',
    initialNote = '',
    initialNoteIsAuto,
    initialLinkedWorkItem = null,
    initialGitHubWorkItem = null,
    initialTaskSourceContext = null,
    initialWorkspaceTarget = null,
    initialWorkspaceStatus,
    initialBaseBranch,
    initialBaseBranchStartPoint,
    initialParentWorktreeId,
    initialChoices,
    keepsSetupChoice = false,
    onCreated,
    isSubmissionCancelled = NEVER_CANCEL_COMPOSER_SUBMIT,
    isInFront,
    draftScopeKey = null,
    telemetrySource,
    enableIssueAutomation = true,
    initialProjectGroupId
  } = options

  const repos = useAppStoreKey('repos')

  const projects = useAppStoreKey('projects')

  const projectGroups = useAppStoreKey('projectGroups')

  const projectHostSetups = useAppStoreKey('projectHostSetups')

  const activeRepoId = useAppStoreKey('activeRepoId')

  const activeWorkspaceExecutionHostId = useAppStoreKey('activeWorkspaceExecutionHostId')

  const settings = useAppStoreKey('settings')

  const rawDefaultWorktreeHostId = normalizeDefaultWorktreeHostId(settings?.defaultWorktreeHostId)

  // Every paired host's columns too, so a host-only lane's + keeps its status; submit scopes it to the target.
  const workspaceStatuses = useAppStoreFields(
    ['workspaceStatuses', 'hostWorkspaceStatuses'],
    useShallow(selectAllKnownWorkspaceStatuses)
  )

  const sshConnectionStates = useAppStoreKey('sshConnectionStates')

  const sshTargetLabels = useAppStoreKey('sshTargetLabels')

  const sshConnectedGeneration = useAppStoreKey('sshConnectedGeneration')

  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')

  const runtimeStatusByEnvironmentId = useRuntimeStatusesView()

  // A distro can stop or appear without a status update from the paired machine.
  const relayedWslHosts = useSyncExternalStore(
    subscribeRelayedWslHosts,
    relayedWslHostsSnapshot,
    relayedWslHostsSnapshot
  )

  const eligibleRepos = useMemo(() => getNewWorkspaceDialogEligibleRepos(repos), [repos])

  const hostOptions = useMemo(
    () =>
      recomputeOn([relayedWslHosts], () =>
        buildComposerHosts(
          { repos, settings, sshTargetLabels, sshConnectionStates, runtimeEnvironments },
          runtimeStatusByEnvironmentId
        )
      ),
    [
      repos,
      settings,
      sshConnectionStates,
      sshTargetLabels,
      runtimeEnvironments,
      runtimeStatusByEnvironmentId,
      relayedWslHosts
    ]
  )

  const workspaceHostScope = useAppStoreFields(
    ['workspaceHostScope', 'visibleWorkspaceHostIds'],
    (state) => resolveComposerHostScope(state, () => hostOptions)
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

  const projectPicker = useComposerProjectOptions({
    projects,
    projectHostSetups,
    eligibleRepos,
    projectGroups,
    hosts: hostOptions,
    settings
  })
  const projectChips = useStartPageProjects(
    Boolean(draftScopeKey),
    projectPicker.listed,
    seedActiveRepoId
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
    projectPicker,
    projectChips,
    preferRecentProject: options.preferRecentProject && !resolvedInitialWorkspaceTarget,
    initialRepoId,
    awaitingProjectChoice: options.awaitingProjectChoice,
    initialEphemeralVmRecipeId,
    initialName,
    initialNote,
    initialNoteIsAuto,
    initialLinkedWorkItem,
    initialGitHubWorkItem,
    initialTaskSourceContext,
    initialWorkspaceTarget: resolvedInitialWorkspaceTarget,
    initialWorkspaceStatus,
    initialBaseBranch,
    initialBaseBranchStartPoint,
    initialParentWorktreeId,
    initialChoices,
    preparingWorkspace: options.preparingWorkspace ?? true,
    keepsSetupChoice,
    onCreated,
    isSubmissionCancelled,
    isInFront,
    draftScopeKey,
    telemetrySource,
    enableIssueAutomation,
    initialProjectGroupId,
    ...COMPOSER_TARGET_ACTIONS,
    repos,
    projects,
    projectGroups,
    projectHostSetups,
    activeRepoId,
    activeWorkspaceExecutionHostId,
    defaultWorktreeHostId,
    settings,
    workspaceStatuses,
    sshConnectionStates,
    sshConnectedGeneration,
    workspaceHostScope,
    eligibleRepos,
    hostOptions,
    actionableHostIds,
    seedActiveRepoId
  }
}
