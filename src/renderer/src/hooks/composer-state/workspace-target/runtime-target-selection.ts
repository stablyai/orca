import { needsVisibleRunTargetHost } from '@/lib/workspace/creation/run-target-host-visibility'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useComposerProjectHostSetupOptions } from './use-composer-project-options'
import { useMemo } from 'react'
import { useRestoredTarget } from './use-is-restored-target'
import { getFolderSourceRepos } from '../../../../../shared/folder-workspaces/folder-workspace-source-repos'
// oxfmt-ignore
import { parseExecutionHostId, getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getSelectedRepoSshGate } from '@/lib/workspace/creation/new-workspace-ssh-gate'
import { selectRepoSshGateInput } from '@/lib/workspace/catalog/repo-ssh-connection'
import { useFolderWorkspaceComposerPathStatus } from '@/lib/workspace/creation/folder/folder-workspace-composer-path-status'
import { useDetectedAgents } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { resolveWorkspaceCreationTarget } from '@/lib/workspace/creation/project-host-workspace-target'
import { isGitRepoKind } from '../../../../../shared/repository/repo-kind'
import { CLIENT_PLATFORM } from '@/lib/workspace/creation/new-workspace'
import { resolveNewTabWindowsShell } from '@/lib/agent-session/launch/new-tab/launch-agent-execution-context'
import { getLocalRepoProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
// oxfmt-ignore
import { resolveRepoExecutionHostPlatform } from '@/runtime/hosts/platform/execution-host-facts'
import { useRuntimeStatusesView } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { repoIsRemote } from '../../../../../shared/agent-launch/startup/agent-launch-remote'
import { getRuntimeEnvironmentIdForRepo } from '@/lib/workspace/ownership/repo-runtime-owner'
import { useEphemeralVmRecipeOptions } from '@/hooks/composer-state/workspace-target/useEphemeralVmRecipeOptions'
import { selectProjectFirstReason } from './runtime-target-selection-copy'
import type { ComposerGroups } from '../composer-groups'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { ExecutionHostPlatformFact } from '@/runtime/hosts/platform/execution-host-platform-fact'

export function useComposerRuntimeTargetSelection(
  groups: Pick<ComposerGroups, 'composerTargetStore' | 'initialTargetState'>
) {
  const {
    actionableHostIds,
    defaultWorktreeHostId,
    eligibleRepos,
    hostOptions,
    initialEphemeralVmRecipeId,
    projectGroups,
    projectPicker,
    projectHostSetups,
    projects,
    repos,
    settings,
    sshConnectionStates,
    workspaceHostScope
  } = groups.composerTargetStore
  const {
    resolvedInitialWorkspaceTarget,
    pendingInitialWorkspaceTarget,
    skipDefaultRepo,
    requestedRepoId,
    selectedProjectGroup,
    selectedProjectHostSetupOverrideId,
    selectedProjectHostSetupOverrideHostId
  } = groups.initialTargetState

  const isProjectGroupTarget = selectedProjectGroup !== null

  const folderSourceRepos = useMemo(
    () => getFolderSourceRepos(repos, projectGroups, selectedProjectGroup),
    [projectGroups, repos, selectedProjectGroup]
  )

  const parsedFolderTargetHost = parseExecutionHostId(selectedProjectGroup?.executionHostId)

  const folderTargetRuntimeEnvironmentId =
    parsedFolderTargetHost?.kind === 'runtime' ? parsedFolderTargetHost.environmentId : null

  const folderTargetConnectionId =
    parsedFolderTargetHost?.kind === 'runtime' ? null : (selectedProjectGroup?.connectionId ?? null)

  const folderTargetIsRemote =
    folderTargetConnectionId !== null || folderTargetRuntimeEnvironmentId !== null

  const folderTargetAgentDetectionTarget = folderTargetRuntimeEnvironmentId
    ? { kind: 'runtime' as const, environmentId: folderTargetRuntimeEnvironmentId }
    : folderTargetConnectionId
      ? { kind: 'ssh' as const, connectionId: folderTargetConnectionId }
      : selectedProjectGroup
        ? { kind: 'local' as const }
        : undefined

  const folderTargetSshState = folderTargetConnectionId
    ? (sshConnectionStates.get(folderTargetConnectionId) ?? null)
    : null

  const {
    selectedRepoSshStatus: folderTargetSshStatus,
    selectedRepoRequiresConnection: folderTargetRequiresConnection,
    selectedRepoConnectInProgress: folderTargetConnectInProgress
  } = getSelectedRepoSshGate({
    connectionId: folderTargetConnectionId,
    status: folderTargetSshState?.status ?? null
  })

  const { pathStatusBlocksCreate: folderPathStatusBlocksCreate, pathStatusProjectError } =
    useFolderWorkspaceComposerPathStatus(
      selectedProjectGroup,
      true,
      folderTargetRuntimeEnvironmentId
    )

  const { detectedIds: folderDetectedIds } = useDetectedAgents(folderTargetAgentDetectionTarget)

  const folderDetectedAgentIds = useMemo<Set<TuiAgent> | null>(
    () => (folderDetectedIds ? new Set(folderDetectedIds) : null),
    [folderDetectedIds]
  )

  const selectedWorkspaceTarget = useMemo(
    () =>
      resolveWorkspaceCreationTarget({
        eligibleRepos: skipDefaultRepo ? [] : eligibleRepos,
        projects,
        projectHostSetups,
        draftRepoId: requestedRepoId,
        projectId: pendingInitialWorkspaceTarget?.projectId,
        hostId: pendingInitialWorkspaceTarget?.hostId,
        projectHostSetupId:
          pendingInitialWorkspaceTarget?.projectHostSetupId ?? selectedProjectHostSetupOverrideId,
        projectHostSetupHostId:
          pendingInitialWorkspaceTarget?.hostId ??
          (selectedProjectHostSetupOverrideId ? selectedProjectHostSetupOverrideHostId : null),
        focusedHostScope: workspaceHostScope,
        // Retarget to default host only while unseeded; an already-chosen repo/override stays stable.
        preferredHostId: requestedRepoId ? null : defaultWorktreeHostId,
        actionableHostIds
      }),
    [
      actionableHostIds,
      defaultWorktreeHostId,
      eligibleRepos,
      pendingInitialWorkspaceTarget,
      skipDefaultRepo,
      projectHostSetups,
      projects,
      requestedRepoId,
      selectedProjectHostSetupOverrideId,
      selectedProjectHostSetupOverrideHostId,
      workspaceHostScope
    ]
  )

  const resolvedRepoId = skipDefaultRepo
    ? ''
    : !isProjectGroupTarget &&
        pendingInitialWorkspaceTarget &&
        selectedWorkspaceTarget.status === 'ready'
      ? selectedWorkspaceTarget.target.repoId
      : requestedRepoId

  const selectedRepo = isProjectGroupTarget
    ? eligibleRepos.find((repo) => repo.id === resolvedRepoId)
    : selectedWorkspaceTarget.status === 'ready' &&
        selectedWorkspaceTarget.target.repoId === resolvedRepoId
      ? selectedWorkspaceTarget.target.repo
      : undefined

  const { initialChoices, initialProjectGroupId, initialRepoId, initialWorkspaceTarget } =
    groups.composerTargetStore
  const openedSetupId = initialWorkspaceTarget?.projectHostSetupId ?? null
  // Older data can list one checkout twice; the resolver then answers with its first row.
  const openedCheckout =
    resolvedInitialWorkspaceTarget.status === 'ready' &&
    projectHostSetups.some(({ id, repoId }) => id === openedSetupId && repoId === initialRepoId)
      ? resolvedInitialWorkspaceTarget.target
      : null
  const { isRestoredTarget, isRestoredStartPoint, moveStartPoint } = useRestoredTarget(
    initialChoices && (initialProjectGroupId || initialRepoId)
      ? {
          groupId: initialProjectGroupId ?? null,
          repoId: openedCheckout?.repoId ?? initialRepoId ?? '',
          hostId: initialWorkspaceTarget?.hostId ?? null,
          setupId: openedCheckout?.projectHostSetupId ?? openedSetupId
        }
      : null,
    selectedProjectGroup || resolvedRepoId
      ? {
          groupId: selectedProjectGroup?.id ?? null,
          repoId: resolvedRepoId,
          hostId: selectedRepo ? getRepoExecutionHostId(selectedRepo) : null,
          setupId:
            selectedRepo && selectedWorkspaceTarget.status === 'ready'
              ? selectedWorkspaceTarget.target.projectHostSetupId
              : null
        }
      : null,
    initialChoices === undefined
  )

  const selectedRepoIsGit = selectedRepo ? isGitRepoKind(selectedRepo) : false

  const selectedRepoExecutionHostId = selectedRepo ? getRepoExecutionHostId(selectedRepo) : null

  const sshStateByEnvironment = useAppStoreKey('sshStateByEnvironment')
  const runtimeStatusByEnvironmentId = useRuntimeStatusesView()
  const selectedRepoProjectRuntime = useMemo(
    () =>
      getLocalRepoProjectExecutionRuntimeContext(
        { projects, repos, settings },
        selectedRepo?.id,
        CLIENT_PLATFORM
      ),
    [projects, repos, selectedRepo?.id, settings]
  )
  const selectedRepoTabWindowsShell = resolveNewTabWindowsShell(
    settings?.terminalWindowsShell,
    selectedRepo?.path,
    selectedRepoProjectRuntime
  )
  // Quote for the repo execution host’s OS, not the client’s (#22204).
  const selectedRepoAgentLaunchFact = useMemo((): ExecutionHostPlatformFact => {
    if (!selectedRepo) {
      return { kind: 'withheld', reason: selectProjectFirstReason(), recovery: 'refreshProjects' }
    }
    return resolveRepoExecutionHostPlatform(
      { sshConnectionStates, sshStateByEnvironment },
      runtimeStatusByEnvironmentId,
      selectedRepo,
      () => selectedRepoProjectRuntime
    )
  }, [
    runtimeStatusByEnvironmentId,
    selectedRepo,
    selectedRepoProjectRuntime,
    sshConnectionStates,
    sshStateByEnvironment
  ])

  // SSH deploys the shim as orca; Linux’s local orca-ide rename must not affect remote commands.
  const selectedRepoIsRemote = selectedRepo ? repoIsRemote(selectedRepo) : false

  const selectedRepoProjectId =
    selectedWorkspaceTarget.status === 'ready' ? selectedWorkspaceTarget.target.projectId : null

  const selectedProjectId = selectedProjectGroup
    ? `project-group:${selectedProjectGroup.id}`
    : selectedRepoProjectId

  const selectedProjectHostSetupId =
    !selectedProjectGroup && selectedWorkspaceTarget.status === 'ready'
      ? selectedWorkspaceTarget.target.projectHostSetupId
      : null

  const projectHostSetupOptions = useComposerProjectHostSetupOptions({
    projectId: selectedRepoProjectId,
    projectHostSetups,
    eligibleRepos,
    hosts: hostOptions,
    selectedSetup:
      selectedWorkspaceTarget.status === 'ready' ? selectedWorkspaceTarget.target : null,
    settings
  })

  const projectOptions = useMemo(
    () => projectPicker.forSelection(selectedRepo?.id),
    [projectPicker, selectedRepo?.id]
  )

  // Why: probes and attachment uploads inspect the selected repo, even though creation defaults still follow host scope.
  const selectedRepoRuntimeEnvironmentId = settings
    ? getRuntimeEnvironmentIdForRepo(
        { repos: selectedRepo ? [selectedRepo] : [], settings },
        selectedRepo?.id ?? null
      )
    : null

  const selectedRepoTarget = useMemo(
    () => (selectedRepo ? ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(selectedRepo)) : null),
    [selectedRepo]
  )

  // Key recipes by repo ID; updateRepo object replacement must not erase the user’s selection.
  const selectedRecipeRepoId = selectedRepo?.id ?? null

  const selectedRecipeRepoConnectionId = selectedRepo?.connectionId ?? null

  // Only probe enabled experiments or hidden features can raise setup errors.
  const ephemeralVmsEnabled = settings?.experimentalEphemeralVms === true

  const {
    recipes: ephemeralVmRecipes,
    selectedRecipeId: selectedEphemeralVmRecipeId,
    setSelectedRecipeId: setSelectedEphemeralVmRecipeId,
    unlistedRecipeId: unlistedEphemeralVmRecipeId,
    restoringRecipe: restoringEphemeralVmRecipe,
    error: ephemeralVmRecipeError
  } = useEphemeralVmRecipeOptions({
    // Placement must not gate this: turning it off drops the user's pick.
    enabled: ephemeralVmsEnabled,
    repoId: selectedRecipeRepoId,
    repoIsGit: selectedRepoIsGit,
    repoConnectionId: selectedRecipeRepoConnectionId,
    repoExecutionHostId: selectedRepo ? getRepoExecutionHostId(selectedRepo) : null,
    projectGroupTarget: isProjectGroupTarget,
    initialRecipeId: initialEphemeralVmRecipeId,
    isRestoredTarget,
    restoresInitialRecipeOnce:
      groups.composerTargetStore.keepsSetupChoice ||
      groups.composerTargetStore.initialChoices !== undefined
  })

  // Why the shared gate: a paired server's own SSH target is read from that server (#25887).
  const selectedRepoSshGateInput = selectedRepo
    ? selectRepoSshGateInput(
        { sshConnectionStates, sshStateByEnvironment },
        runtimeStatusByEnvironmentId,
        selectedRepo
      )
    : null
  const selectedRepoConnectionId = selectedRepoSshGateInput?.connectionId ?? null

  const { selectedRepoSshStatus, selectedRepoRequiresConnection, selectedRepoConnectInProgress } =
    getSelectedRepoSshGate({
      connectionId: selectedRepoConnectionId,
      status: selectedRepoSshGateInput?.status ?? null
    })

  // Keep the active project selected; Create waits for a visible host (#38669).
  const selectedTargetNeedsVisibleHost =
    !isProjectGroupTarget &&
    needsVisibleRunTargetHost(selectedWorkspaceTarget, hostOptions, selectedEphemeralVmRecipeId)

  return {
    isProjectGroupTarget,
    isRestoredTarget,
    isRestoredStartPoint,
    moveStartPoint,
    folderSourceRepos,
    folderTargetRuntimeEnvironmentId,
    folderTargetConnectionId,
    folderTargetIsRemote,
    folderTargetAgentDetectionTarget,
    folderTargetSshStatus,
    folderTargetRequiresConnection,
    folderTargetConnectInProgress,
    folderPathStatusBlocksCreate,
    pathStatusProjectError,
    folderDetectedAgentIds,
    selectedWorkspaceTarget,
    repoId: resolvedRepoId,
    selectedRepo,
    selectedRepoIsGit,
    selectedRepoExecutionHostId,
    selectedRepoAgentLaunchFact,
    selectedRepoTabWindowsShell,
    selectedRepoIsRemote,
    selectedRepoProjectId,
    selectedProjectId,
    selectedProjectHostSetupId,
    projectHostSetupOptions,
    projectOptions,
    selectedRepoRuntimeEnvironmentId,
    selectedRepoTarget,
    ephemeralVmsEnabled,
    ephemeralVmRecipes,
    selectedEphemeralVmRecipeId,
    unlistedEphemeralVmRecipeId,
    restoringEphemeralVmRecipe,
    setSelectedEphemeralVmRecipeId,
    ephemeralVmRecipeError,
    selectedRepoConnectionId,
    selectedRepoSshStatus,
    selectedRepoRequiresConnection,
    selectedTargetNeedsVisibleHost,
    selectedRepoConnectInProgress
  }
}
