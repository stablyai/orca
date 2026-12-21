import type { ComposerModel } from '../composer-model'
import type { ComposerInitialTargetModel } from './initial-target-model'

type ComposerInitialTargetStateInput = Pick<
  ComposerModel,
  | 'actionableHostIds'
  | 'activeWorkspaceExecutionHostId'
  | 'defaultWorktreeHostId'
  | 'eligibleRepos'
  | 'decisions'
  | 'initialProjectGroup'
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

import { useMemo, useRef, useState } from 'react'
import { isWorkspaceStatusId } from '../../../../../shared/workspace/status/workspace-statuses'
import { resolveWorkspaceCreationTarget } from '@/lib/workspace/creation/project-host-workspace-target'
import {
  findActionableFolderProjectGroup,
  folderProjectGroupTarget
} from '@/lib/workspace/creation/folder-project-group-target'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'

export function useComposerInitialTargetState(input: ComposerInitialTargetStateInput) {
  const {
    actionableHostIds,
    activeWorkspaceExecutionHostId,
    defaultWorktreeHostId,
    decisions,
    eligibleRepos,
    initialProjectGroup,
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

  const savedHostId = persistDraft ? (newWorkspaceDraft?.hostId ?? null) : null
  const draftHostId = draftProjectGroupId ? null : savedHostId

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

  const [selectedGroupTarget, setSelectedGroupTarget] = useState<
    ComposerInitialTargetModel['selectedGroupTarget']
  >(
    () =>
      initialProjectGroup ??
      (draftProjectGroupId ? { projectGroupId: draftProjectGroupId, hostId: savedHostId } : null)
  )

  const userSelectedHostRef = useRef(
    Boolean(initialWorkspaceTarget?.hostId || initialWorkspaceTarget?.projectHostSetupId)
  )

  const [projectError, setProjectError] = useState<string | null>(null)

  const repoId = repoIdOverride ?? internalRepoId

  const selectedProjectGroup = useMemo<ProjectGroup | null>(
    () =>
      findActionableFolderProjectGroup({
        projectGroups,
        groupId: selectedGroupTarget?.projectGroupId,
        hostId: selectedGroupTarget?.hostId,
        actionableHostIds
      }),
    [actionableHostIds, projectGroups, selectedGroupTarget]
  )

  // Once an older draft resolves to a unique group, keep that host across catalog refreshes.
  if (selectedGroupTarget?.hostId === null && selectedProjectGroup) {
    setSelectedGroupTarget(folderProjectGroupTarget(selectedProjectGroup))
  }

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
    selectedGroupTarget,
    setSelectedGroupTarget,
    userSelectedHostRef,
    projectError,
    setProjectError,
    repoId,
    selectedProjectGroup
  }
}
