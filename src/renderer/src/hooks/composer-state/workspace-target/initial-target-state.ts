import type { ComposerModel } from '../composer-model'
import type { ComposerInitialTargetModel } from './initial-target-model'

type ComposerInitialTargetStateInput = Pick<
  ComposerModel,
  | 'actionableHostIds'
  | 'activeWorkspaceExecutionHostId'
  | 'defaultWorktreeHostId'
  | 'eligibleRepos'
  | 'decisions'
  | 'initialProjectGroupId'
  | 'initialRepoId'
  | 'initialTaskSourceContext'
  | 'initialWorkspaceTarget'
  | 'initialWorkspaceStatus'
  | 'newWorkspaceDraft'
  | 'persistDraft'
  | 'projectGroups'
  | 'projectHostSetups'
  | 'projects'
  | 'repoIdOverride'
  | 'seedActiveRepoId'
  | 'workspaceHostScope'
  | 'workspaceStatuses'
>

import { useEffect, useMemo, useRef, useState } from 'react'
import { isWorkspaceStatusId } from '../../../../../shared/workspace/status/workspace-statuses'
import { resolveWorkspaceCreationTarget } from '@/lib/workspace/creation/project-host-workspace-target'
import { findActionableFolderProjectGroup } from '@/lib/workspace/creation/new-workspace-project-options'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'

export function useComposerInitialTargetState(input: ComposerInitialTargetStateInput) {
  const {
    actionableHostIds,
    activeWorkspaceExecutionHostId,
    defaultWorktreeHostId,
    decisions,
    eligibleRepos,
    initialProjectGroupId,
    initialRepoId,
    initialTaskSourceContext,
    initialWorkspaceTarget,
    initialWorkspaceStatus,
    newWorkspaceDraft,
    persistDraft,
    projectGroups,
    projectHostSetups,
    projects,
    repoIdOverride,
    seedActiveRepoId,
    workspaceHostScope,
    workspaceStatuses
  } = input
  const { resolveInitialWorkspaceRunSeed } = decisions

  const draftRepoId = persistDraft ? (newWorkspaceDraft?.repoId ?? null) : null

  const draftProjectId = persistDraft ? (newWorkspaceDraft?.projectId ?? null) : null

  const draftProjectGroupId = persistDraft ? (newWorkspaceDraft?.projectGroupId ?? null) : null

  const draftHostId = persistDraft ? (newWorkspaceDraft?.hostId ?? null) : null

  const draftProjectHostSetupId = persistDraft
    ? (newWorkspaceDraft?.projectHostSetupId ?? null)
    : null

  const initialRunSeed = resolveInitialWorkspaceRunSeed({
    draftProjectId,
    draftHostId,
    draftProjectHostSetupId,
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

  const resolvedInitialWorkspaceTarget = resolveWorkspaceCreationTarget({
    eligibleRepos,
    projects,
    projectHostSetups,
    draftRepoId,
    initialRepoId,
    activeRepoId: seedActiveRepoId,
    projectId: initialRunSeed.projectId,
    hostId: initialRunSeed.hostId,
    projectHostSetupId: initialRunSeed.projectHostSetupId,
    projectHostSetupHostId: initialWorkspaceTarget ? initialRunSeed.hostId : null,
    focusedHostScope: workspaceHostScope,
    preferredHostId: defaultWorktreeHostId,
    activeHostId: activeWorkspaceExecutionHostId,
    actionableHostIds
  })

  const resolvedInitialRepoId =
    resolvedInitialWorkspaceTarget.status === 'ready'
      ? resolvedInitialWorkspaceTarget.target.repoId
      : initialWorkspaceTarget
        ? (draftRepoId ?? initialRepoId ?? '')
        : ''

  const [pendingInitialWorkspaceTarget, setPendingInitialWorkspaceTarget] = useState<
    ComposerInitialTargetModel['initialRunSeed'] | null
  >(
    initialWorkspaceTarget && resolvedInitialWorkspaceTarget.status === 'unavailable'
      ? initialRunSeed
      : null
  )

  const [internalRepoId, setInternalRepoId] = useState<string>(resolvedInitialRepoId)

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

  const initialFolderProjectGroupId = initialProjectGroupId ?? draftProjectGroupId

  const initialFolderProjectGroup = findActionableFolderProjectGroup({
    projectGroups,
    groupId: initialFolderProjectGroupId,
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

  const repoId = repoIdOverride ?? internalRepoId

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
    if (
      selectedProjectGroupId ||
      !initialFolderProjectGroupId ||
      initialProjectGroupAppliedRef.current
    ) {
      return
    }
    const nextGroup = findActionableFolderProjectGroup({
      projectGroups,
      groupId: initialFolderProjectGroupId,
      actionableHostIds
    })
    if (nextGroup) {
      initialProjectGroupAppliedRef.current = true
      setSelectedProjectGroupId(nextGroup.id)
    }
  }, [actionableHostIds, initialFolderProjectGroupId, projectGroups, selectedProjectGroupId])

  return {
    draftRepoId,
    draftProjectId,
    draftProjectGroupId,
    draftHostId,
    draftProjectHostSetupId,
    initialRunSeed,
    pendingInitialWorkspaceTarget,
    setPendingInitialWorkspaceTarget,
    resolvedInitialWorkspaceStatus,
    resolvedInitialWorkspaceTarget,
    resolvedInitialRepoId,
    internalRepoId,
    setInternalRepoId,
    selectedProjectHostSetupOverrideId,
    setSelectedProjectHostSetupOverrideId,
    selectedProjectHostSetupOverrideHostId,
    setSelectedProjectHostSetupOverrideHostId,
    initialFolderProjectGroupId,
    initialFolderProjectGroup,
    selectedProjectGroupId,
    setSelectedProjectGroupId,
    initialProjectGroupAppliedRef,
    userSelectedHostRef,
    projectError,
    setProjectError,
    repoId,
    selectedProjectGroup
  }
}
