import type {
  ComposerFilled,
  ComposerSnapshotSource
} from '@/hooks/composer-state/composer-choices'
import type { ComposerCardProps } from '@/hooks/useComposerState'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { shouldPreserveWorkspaceSourceOnRepoChange } from '#shared/new-workspace/workspace-source'
import type { Repo } from '#shared/repository/repo-types'
import {
  asksForNewWorkspace,
  isReopenedCreate,
  type ComposerModalData
} from '../new-workspace/composer/composer-modal-data'

/** A draft whose project was removed keeps what does not depend on it. */
export function withoutRemovedProject(
  data: ComposerModalData,
  repos: readonly Pick<Repo, 'id'>[]
): ComposerModalData {
  const { initialRepoId, initialWorkspaceTarget, linkedWorkItem, resumed } = data
  const hostId = initialWorkspaceTarget?.hostId ?? LOCAL_EXECUTION_HOST_ID
  if (
    !resumed?.choices ||
    data.initialProjectGroupId ||
    // Another computer's projects can still be on their way.
    hostId !== LOCAL_EXECUTION_HOST_ID ||
    repos.some(({ id }) => id === initialRepoId)
  ) {
    return data
  }
  const { note, autoName, autoNote } = resumed.choices
  const keepsSource = linkedWorkItem && shouldPreserveWorkspaceSourceOnRepoChange(linkedWorkItem)
  return {
    prefilledName: data.prefilledName,
    ...(keepsSource ? { linkedWorkItem, taskSourceContext: data.taskSourceContext } : {}),
    initialWorkspaceStatus: data.initialWorkspaceStatus,
    startsWorkspace: data.startsWorkspace,
    reopened: data.reopened,
    telemetrySource: data.telemetrySource,
    resumed: { ...resumed, members: undefined, choices: { note, autoName, autoNote } }
  }
}

/** Adds what only an event may read. */
export function withFilled(
  resume: ComposerModalData,
  { autoFills, pullRequest }: ComposerFilled
): ComposerModalData {
  return {
    ...resume,
    initialGitHubWorkItem: pullRequest ?? undefined,
    resumed: resume.resumed && {
      ...resume.resumed,
      choices: { ...resume.resumed.choices, ...autoFills }
    }
  }
}

type StartPageResumeInput = {
  modalData: ComposerModalData
  cardProps: ComposerCardProps
  form: ComposerSnapshotSource
  projectGroupId: string | null
  awaitingProjectChoice: boolean
  resumed: Omit<NonNullable<ComposerModalData['resumed']>, 'choices' | 'openedName'>
}

/** Opening data that brings the page's form back as it is now. A draft is stored, so it stays small. */
export function startPageResume({
  modalData,
  cardProps,
  form,
  projectGroupId,
  awaitingProjectChoice,
  resumed
}: StartPageResumeInput): ComposerModalData {
  const { selectedProjectId, selectedRepoExecutionHostId, repoId } = cardProps
  return {
    // Keep a late project unless an explicit host pick superseded it.
    initialRepoId: awaitingProjectChoice ? undefined : repoId || modalData.initialRepoId,
    initialProjectGroupId: projectGroupId ?? undefined,
    initialWorkspaceTarget:
      projectGroupId || awaitingProjectChoice
        ? undefined
        : selectedProjectId && selectedRepoExecutionHostId
          ? {
              projectId: selectedProjectId,
              hostId: selectedRepoExecutionHostId,
              projectHostSetupId: cardProps.selectedProjectHostSetupId ?? null
            }
          : modalData.initialWorkspaceTarget,
    initialEphemeralVmRecipeId: form.ephemeralVmRecipeId ?? undefined,
    initialBaseBranch: cardProps.baseBranch,
    initialBaseBranchStartPoint: form.baseBranchStartPoint,
    initialParentWorktreeId: form.parentWorktreeId ?? undefined,
    initialWorkspaceStatus: modalData.initialWorkspaceStatus,
    prefilledName: cardProps.name || undefined,
    linkedWorkItem: cardProps.linkedWorkItem ?? undefined,
    taskSourceContext: form.taskSourceContext ?? undefined,
    startsWorkspace: asksForNewWorkspace(modalData) || undefined,
    reopened: isReopenedCreate(modalData) || undefined,
    lockProject: modalData.lockProject,
    enableIssueAutomation: modalData.enableIssueAutomation,
    telemetrySource: modalData.telemetrySource,
    resumed: {
      ...resumed,
      choices: form.choices,
      openedName: modalData.resumed ? modalData.resumed.openedName : modalData.prefilledName
    }
  }
}
