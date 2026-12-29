import type { ComposerGroups } from '../composer-groups'
import { useEffect, useMemo, useRef, useState } from 'react'
import { isWorkspaceStatusId } from '../../../../../shared/workspace/status/workspace-statuses'
import { resolveWorkspaceCreationTarget } from '@/lib/workspace/creation/project-host-workspace-target'
import { findActionableFolderProjectGroup } from '@/lib/workspace/creation/new-workspace-project-options'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import { resolveInitialWorkspaceRunSeed } from '../composer-decisions'

export function useComposerInitialTargetState(groups: Pick<ComposerGroups, 'composerTargetStore'>) {
  const {
    actionableHostIds,
    activeWorkspaceExecutionHostId,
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

  const suggestedProject = preferRecentProject ? projectChips?.ranked[0] : undefined
  const suggested = suggestedProject?.kind === 'project' ? suggestedProject : undefined
  const [resolvedInitialWorkspaceTarget] = useState(() =>
    resolveWorkspaceCreationTarget({
      ...(preferRecentProject && !suggested?.checkout
        ? projectPicker.projectRows
        : { eligibleRepos, projectHostSetups }),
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

  const [requestedRepoId, setRequestedRepoId] = useState<string>(resolvedInitialRepoId)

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

  const initialFolderProjectGroup = findActionableFolderProjectGroup({
    projectGroups,
    groupId:
      initialProjectGroupId ??
      (suggestedProject?.kind === 'project-group' ? suggestedProject.projectGroupId : null),
    actionableHostIds
  })

  const [selectedProjectGroupId, setSelectedProjectGroupId] = useState<string | null>(
    initialFolderProjectGroup?.id ?? null
  )

  const initialProjectGroupAppliedRef = useRef(Boolean(initialFolderProjectGroup))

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

  if (selectedProjectGroupId && !selectedProjectGroup) {
    setSelectedProjectGroupId(null)
  }

  useEffect(() => {
    if (selectedProjectGroupId || !initialProjectGroupId || initialProjectGroupAppliedRef.current) {
      return
    }
    const nextGroup = findActionableFolderProjectGroup({
      projectGroups,
      groupId: initialProjectGroupId,
      actionableHostIds
    })
    if (nextGroup) {
      initialProjectGroupAppliedRef.current = true
      setSelectedProjectGroupId(nextGroup.id)
    }
  }, [actionableHostIds, initialProjectGroupId, projectGroups, selectedProjectGroupId])

  return {
    pendingInitialWorkspaceTarget,
    setPendingInitialWorkspaceTarget,
    resolvedInitialWorkspaceStatus,
    setRequestedRepoId,
    selectedProjectHostSetupOverrideId,
    setSelectedProjectHostSetupOverrideId,
    selectedProjectHostSetupOverrideHostId,
    setSelectedProjectHostSetupOverrideHostId,
    setSelectedProjectGroupId,
    initialProjectGroupAppliedRef,
    userSelectedHostRef,
    projectError,
    setProjectError,
    requestedRepoId,
    selectedProjectGroup
  }
}
