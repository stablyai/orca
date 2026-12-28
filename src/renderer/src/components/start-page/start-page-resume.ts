import type {
  ComposerFilled,
  ComposerSnapshotSource
} from '@/hooks/composer-state/composer-choices'
import type { ComposerCardProps } from '@/hooks/useComposerState'
import { getLinearLinkedWorkItemBranchName } from '@/lib/work-items/linear/linear-linked-work-item'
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
  const { initialRepoId, initialWorkspaceTarget, resumed } = data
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
  return withoutProject(data)
}

/** What a form holds that does not depend on its project. */
export function withoutProject(data: ComposerModalData): ComposerModalData {
  const { linkedWorkItem, recovery, resumed } = data
  const { note, autoName, autoNote } = resumed?.choices ?? {}
  const keepsSource = linkedWorkItem && shouldPreserveWorkspaceSourceOnRepoChange(linkedWorkItem)
  const linearBranch = keepsSource ? getLinearLinkedWorkItemBranchName(linkedWorkItem) : undefined
  return {
    prefilledName: data.prefilledName,
    ...(keepsSource ? { linkedWorkItem, taskSourceContext: data.taskSourceContext } : {}),
    initialWorkspaceStatus: data.initialWorkspaceStatus,
    startsWorkspace: data.startsWorkspace,
    reopened: data.reopened,
    telemetrySource: data.telemetrySource,
    recovery,
    resumed: resumed && {
      ...resumed,
      members: undefined,
      choices: {
        note,
        autoName,
        autoNote,
        branchNameOverride: linearBranch,
        branchNameOverridePreservesNameEdits: linearBranch ? true : undefined
      }
    }
  }
}

type StartPageResumeInput = {
  modalData: ComposerModalData
  cardProps: ComposerCardProps
  form: ComposerSnapshotSource
  projectGroupId: string | null
  resumed: Omit<NonNullable<ComposerModalData['resumed']>, 'choices' | 'openedName'>
}

/** Opening data that brings the page's form back as it is now. A draft is stored, so it stays small. */
export function startPageResume({
  modalData,
  cardProps,
  form,
  projectGroupId,
  resumed
}: StartPageResumeInput): ComposerModalData {
  const { selectedProjectId, selectedRepoExecutionHostId, repoId } = cardProps
  return {
    // Shown before its project's computer answers, the form has not found the saved project yet.
    initialRepoId: repoId || modalData.initialRepoId,
    initialProjectGroupId: projectGroupId ?? undefined,
    initialWorkspaceTarget: projectGroupId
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

/** What a merge request's lookup resolved. Create looks it up again, on whichever host is picked then. */
const RESOLVED_CHECKOUT = {
  compareBaseRef: undefined,
  branchNameOverride: undefined,
  branchNameOverridePreservesNameEdits: undefined,
  pushTarget: undefined,
  forkPushWarning: undefined
}

/** Opening data for Reopen, when a create failed after its form had closed. */
export function reopenedCreate({
  modalData,
  cardProps,
  form,
  filled,
  agent
}: Pick<StartPageResumeInput, 'modalData' | 'cardProps' | 'form'> & {
  filled: ComposerFilled
  agent: Omit<NonNullable<ComposerModalData['recovery']>, 'note'>
}): ComposerModalData {
  const { setupDecision, defaultSetupDecision, note } = cardProps
  const { choices, repoRow } = form
  // The dialog does not track whether Run or Skip was the user's own pick.
  const pickedSetup =
    !choices.setupDecision && setupDecision && setupDecision !== defaultSetupDecision
      ? { setupDecision, setupDecisionRow: repoRow }
      : {}
  const resumed = { places: {}, command: '', projectless: false }
  const data = startPageResume({ modalData, cardProps, form, projectGroupId: null, resumed })
  const basePickedByHand = form.baseBranchStartPoint || choices.branchIntent
  const resolvedByLookup = data.linkedWorkItem?.type === 'mr' && !basePickedByHand
  return {
    ...data,
    startsWorkspace: true,
    reopened: true,
    initialBaseBranch: resolvedByLookup ? undefined : data.initialBaseBranch,
    initialGitHubWorkItem: filled.pullRequest ?? undefined,
    recovery: { ...agent, note },
    resumed: {
      ...resumed,
      openedName: data.resumed?.openedName,
      choices: {
        ...choices,
        ...pickedSetup,
        ...filled.autoFills,
        ...(resolvedByLookup ? RESOLVED_CHECKOUT : {})
      }
    }
  }
}
