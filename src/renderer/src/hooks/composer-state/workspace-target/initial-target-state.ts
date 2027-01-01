import type { ComposerGroups } from '../composer-groups'
import { useMemo, useRef, useState } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { isWorkspaceStatusId } from '#shared/workspace/status/workspace-statuses'
import { resolveWorkspaceCreationTarget } from '@/lib/workspace/creation/project-host-workspace-target'
import { findActionableFolderProjectGroup } from '@/lib/workspace/creation/new-workspace-project-options'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import { resolveInitialWorkspaceRunSeed } from '../composer-decisions'

export function useComposerInitialTargetState(groups: Pick<ComposerGroups, 'composerTargetStore'>) {
  const {
    actionableHostIds,
    activeWorkspaceExecutionHostId,
    awaitingProjectChoice,
    defaultWorktreeHostId,
    eligibleRepos,
    initialProjectGroupId,
    initialRepoId,
    initialTaskSourceContext,
    initialWorkspaceTarget,
    initialWorkspaceStatus,
    preferRecentProject,
    projectChips,
    projectGroups,
    projectPicker,
    projectHostSetups,
    projects,
    seedActiveRepoId,
    workspaceHostScope,
    workspaceStatuses
  } = groups.composerTargetStore

  const initialRunSeed = resolveInitialWorkspaceRunSeed({
    initialWorkspaceTarget,
    initialTaskSourceContext
  })

  const resolvedInitialWorkspaceStatus = useMemo(
    () =>
      initialWorkspaceStatus && isWorkspaceStatusId(initialWorkspaceStatus, workspaceStatuses)
        ? initialWorkspaceStatus
        : undefined,
    [initialWorkspaceStatus, workspaceStatuses]
  )

  const suggestedProject =
    preferRecentProject && !awaitingProjectChoice ? projectChips?.ranked[0] : undefined
  const suggested = suggestedProject?.kind === 'project' ? suggestedProject : undefined
  const [resolvedInitialWorkspaceTarget] = useState(() =>
    resolveWorkspaceCreationTarget({
      ...(preferRecentProject && !awaitingProjectChoice && !suggested?.checkout
        ? projectPicker.projectRows
        : { eligibleRepos: awaitingProjectChoice ? [] : eligibleRepos, projectHostSetups }),
      projects,
      initialRepoId,
      activeRepoId: seedActiveRepoId,
      projectId: suggested?.projectId ?? initialRunSeed.projectId,
      hostId: initialRunSeed.hostId,
      projectHostSetupId:
        suggested?.checkout?.projectHostSetupId ?? initialRunSeed.projectHostSetupId,
      projectHostSetupHostId:
        suggested?.checkout?.hostId ?? (initialWorkspaceTarget ? initialRunSeed.hostId : null),
      focusedHostScope: workspaceHostScope,
      preferredHostId: defaultWorktreeHostId,
      activeHostId: activeWorkspaceExecutionHostId,
      actionableHostIds
    })
  )

  const resolvedInitialRepoId =
    resolvedInitialWorkspaceTarget.status === 'ready'
      ? resolvedInitialWorkspaceTarget.target.repoId
      : initialWorkspaceTarget
        ? (initialRepoId ?? '')
        : ''

  const [pendingInitialWorkspaceTarget, setPendingInitialWorkspaceTarget] = useState<ReturnType<
    typeof resolveInitialWorkspaceRunSeed
  > | null>(
    initialWorkspaceTarget && resolvedInitialWorkspaceTarget.status === 'unavailable'
      ? initialRunSeed
      : null
  )

  // Empty uses the first available project. Null waits for a choice even if the catalog fills in.
  const [requestedRepoId, setRequestedRepoId] = useState<string | null>(
    awaitingProjectChoice ? null : resolvedInitialRepoId
  )

  /** Set when several hosts share the requested repo id. */
  const [requestedRepoHostId, setRequestedRepoHostId] = useState<ExecutionHostId | null>(null)

  const [selectedProjectHostSetupOverrideId, setSelectedProjectHostSetupOverrideId] = useState<
    string | null
  >(
    resolvedInitialWorkspaceTarget.status === 'ready'
      ? resolvedInitialWorkspaceTarget.target.projectHostSetupId
      : null
  )

  const [selectedProjectHostSetupOverrideHostId, setSelectedProjectHostSetupOverrideHostId] =
    useState(
      resolvedInitialWorkspaceTarget.status === 'ready'
        ? resolvedInitialWorkspaceTarget.target.hostId
        : null
    )

  // Keep the requested group while its host loads, until the user chooses another destination.
  const [selectedProjectGroupId, setSelectedProjectGroupId] = useState<string | null>(
    initialProjectGroupId ??
      (suggestedProject?.kind === 'project-group' ? suggestedProject.projectGroupId : null)
  )

  const userSelectedHostRef = useRef(
    Boolean(initialWorkspaceTarget?.hostId || initialWorkspaceTarget?.projectHostSetupId)
  )

  const [projectError, setProjectError] = useState<string | null>(null)

  const selectedProjectGroup = useMemo<ProjectGroup | null>(
    () =>
      findActionableFolderProjectGroup({
        projectGroups,
        groupId: selectedProjectGroupId,
        actionableHostIds
      }),
    [actionableHostIds, projectGroups, selectedProjectGroupId]
  )

  const pendingProjectGroupId = selectedProjectGroup ? null : selectedProjectGroupId
  return {
    resolvedInitialWorkspaceTarget,
    pendingInitialWorkspaceTarget,
    setPendingInitialWorkspaceTarget,
    resolvedInitialWorkspaceStatus,
    setRequestedRepoId,
    requestedRepoHostId,
    setRequestedRepoHostId,
    selectedProjectHostSetupOverrideId,
    setSelectedProjectHostSetupOverrideId,
    selectedProjectHostSetupOverrideHostId,
    setSelectedProjectHostSetupOverrideHostId,
    setSelectedProjectGroupId,
    pendingProjectGroupId,
    skipDefaultRepo: pendingProjectGroupId !== null || requestedRepoId === null,
    awaitingProjectChoice: requestedRepoId === null,
    waitForProjectChoice: () => {
      setPendingInitialWorkspaceTarget(null)
      setSelectedProjectGroupId(null)
      setSelectedProjectHostSetupOverrideId(null)
      setSelectedProjectHostSetupOverrideHostId(null)
      setRequestedRepoId(null)
    },
    userSelectedHostRef,
    projectError,
    setProjectError,
    requestedRepoId: requestedRepoId ?? '',
    selectedProjectGroup
  }
}
