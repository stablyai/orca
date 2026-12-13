import { useAppStore } from '@/store/index'
import { prepareEphemeralVmWorkspaceTarget } from '@/runtime/ephemeral-vm/ephemeral-vm-workspace-target'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import {
  getProjectIdentityKey,
  isHostLocalProjectId,
  isProjectRemoteIdentityPending
} from '../../../../../shared/project/host-setup/project-host-setup-projection'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { translate } from '@/i18n/i18n'
import { cleanupFailedEphemeralVmWorkspace } from '@/runtime/ephemeral-vm/ephemeral-vm-failed-create-cleanup'
import { gateVmCreateOnEnvironmentCheck } from '@/runtime/ephemeral-vm/ephemeral-vm-environment-check'
import {
  hideVmCreateCheckout,
  settleVmCreateCheckoutAfterCleanup
} from '@/runtime/ephemeral-vm/vm-create-hidden-checkouts'
import {
  appendProvisioningLog,
  appendProvisioningWarnings
} from '@/lib/workspace/creation/pending-creation-provisioning-log'
import {
  cloudTaskFolderMemberBaseBranches,
  cloudTaskFolderPlan,
  cloudTaskFolderSetupArgs,
  registerCloudTaskFolderMembers
} from './ephemeral-vm-cloud-task-folder'
import {
  beginCloudCreate,
  cloudCreateIdempotency,
  cloudEnvironmentCheckContext,
  gateCloudCreateBeforeWorkspace,
  notePhase,
  notifyVmCreateFailed,
  restartVmCreate
} from './ephemeral-vm-worktree-creation-cloud'

export async function prepareRequestForCreate(
  creationId: string,
  request: WorktreeCreationRequest
): Promise<WorktreeCreationRequest | null> {
  if (request.ephemeralVmRecipe && !request.ephemeralVmRuntimeId) {
    return prepareEphemeralVmRecipeRequest(creationId, request, request.ephemeralVmRecipe)
  }
  return request
}

async function prepareEphemeralVmRecipeRequest(
  creationId: string,
  request: WorktreeCreationRequest,
  recipe: NonNullable<WorktreeCreationRequest['ephemeralVmRecipe']>
): Promise<WorktreeCreationRequest | null> {
  const store = useAppStore.getState()
  if (recipe.checkoutMode === 'provisioned-root' && request.sparseCheckout) {
    store.updatePendingWorktreeCreation(creationId, {
      status: 'error',
      error: getProvisionedRootSparseCheckoutError()
    })
    return null
  }
  const sourceRepo = store.repos.find((repo) => repo.id === recipe.sourceRepoId)
  const projectId = resolvePortableEphemeralVmProjectId(sourceRepo) ?? recipe.projectId
  // Why: the VM's checkout gets its own repo: id, so the runtime can never link it to a host-local project.
  if (isHostLocalProjectId(projectId)) {
    store.updatePendingWorktreeCreation(creationId, {
      status: 'error',
      error:
        sourceRepo && isProjectRemoteIdentityPending(sourceRepo)
          ? translate(
              'auto.lib.ephemeralVmWorktreeCreation.remoteIdentityPending',
              "Orca is still checking this repository's Git remote. Try again shortly."
            )
          : translate(
              'auto.lib.ephemeralVmWorktreeCreation.hostLocalProjectUnsupported',
              'Ephemeral VMs need a project with a network Git remote, such as GitHub. Add one to this repository, then try again after Orca re-checks it, which can take a few minutes.'
            )
    })
    return null
  }
  store.updatePendingWorktreeCreation(creationId, {
    phase: 'provisioning-vm',
    provisioningLog: '',
    provisioningLogStamps: [],
    // A retry provisions a new VM; the sheet must not act on the last one.
    vmEnvironmentId: undefined
  })
  beginCloudCreate(creationId, recipe)
  const unsubscribeProvisionEvents = window.api.ephemeralVm.onProvisionEvent?.((event) => {
    if (event.provisionId !== creationId || event.stream !== 'stderr') {
      return
    }
    appendProvisioningLog(creationId, event.chunk)
  })
  let preparedTarget: Awaited<ReturnType<typeof prepareEphemeralVmWorkspaceTarget>>
  // A multi-repo project: the sandbox holds every repository; its folder becomes a task folder of them.
  const taskFolder = cloudTaskFolderPlan(recipe)
  try {
    preparedTarget = await prepareEphemeralVmWorkspaceTarget({
      repoId: recipe.sourceRepoId,
      recipeId: recipe.recipeId,
      projectId,
      workspaceName: request.name,
      ...(recipe.checkoutMode === 'provisioned-root'
        ? {
            branch: request.branchNameOverride ?? request.name,
            ...(request.baseBranch ? { ref: request.baseBranch } : {})
          }
        : {}),
      provisionId: creationId,
      ...cloudCreateIdempotency(recipe.recipeId, creationId),
      setupExistingFolder: async (args) => {
        // The VM's checkout folder is named "project"; register it under the real project's name.
        const displayName =
          useAppStore.getState().projects.find((project) => project.id === args.projectId)
            ?.displayName ?? sourceRepo?.displayName
        // Why: the user picked an existing project; the VM's checkout joining it is not a new project.
        const setupArgs = taskFolder ? cloudTaskFolderSetupArgs(taskFolder, args) : args
        const setup = await store.setupProjectExistingFolder(
          displayName ? { ...setupArgs, displayName } : setupArgs,
          { quiet: true }
        )
        if (setup && taskFolder) {
          // Throws into the create's failure path (the sandbox is cleaned up there).
          await registerCloudTaskFolderMembers(args, taskFolder)
        }
        if (setup) {
          // Why: until the create adopts it, the VM's primary checkout is not a workspace; the pending row stands for it.
          hideVmCreateCheckout(creationId, { repoId: setup.repo.id, path: setup.repo.path })
        }
        return setup
      }
    })
  } finally {
    unsubscribeProvisionEvents?.()
  }
  if (!preparedTarget.ok) {
    notePhase(creationId, 'failed')
    if (!useAppStore.getState().pendingWorktreeCreations[creationId]) {
      return null
    }
    useAppStore.getState().updatePendingWorktreeCreation(creationId, {
      status: 'error',
      error: preparedTarget.error,
      errorCode: preparedTarget.errorCode
    })
    notifyVmCreateFailed(creationId, preparedTarget)
    return null
  }
  appendProvisioningWarnings(creationId, preparedTarget.warnings)
  if (preparedTarget.environmentId) {
    useAppStore
      .getState()
      .updatePendingWorktreeCreation(creationId, { vmEnvironmentId: preparedTarget.environmentId })
    // Why: the VM's first connect may have just deployed this server; host badges and removal read it.
    notePhase(creationId, 'runtime-catalog-start')
    try {
      useAppStore.getState().setRuntimeEnvironments(await window.api.runtimeEnvironments.list())
    } catch {
      // A stale catalog only delays host badges; removal re-reads it.
    }
    notePhase(creationId, 'runtime-catalog-end')
  }
  const preparedRequest: WorktreeCreationRequest = {
    ...request,
    repoId: preparedTarget.setup.repo.id,
    ...(preparedTarget.checkoutMode === 'provisioned-root'
      ? { baseBranch: request.baseBranch, compareBaseRef: request.compareBaseRef }
      : getEphemeralVmPortableBaseSelection(request)),
    ...(taskFolder ? taskFolderBaseBranches(taskFolder, request) : {}),
    ephemeralVmRuntimeId: preparedTarget.runtimeId,
    ephemeralVmCheckoutMode: preparedTarget.checkoutMode,
    ...(preparedTarget.expectedRefHead
      ? { ephemeralVmExpectedRefHead: preparedTarget.expectedRefHead }
      : {}),
    ...(preparedTarget.environmentId
      ? { ephemeralVmRuntimeEnvironmentId: preparedTarget.environmentId }
      : {}),
    workspaceRunContext: {
      kind: 'workspace-run',
      projectId: preparedTarget.setup.setup.projectId,
      hostId: preparedTarget.setup.setup.hostId,
      projectHostSetupId: preparedTarget.setup.setup.id,
      repoId: preparedTarget.setup.repo.id,
      path: preparedTarget.setup.repo.path
    }
  }
  notePhase(creationId, 'env-check-start')
  const gate = !useAppStore.getState().pendingWorktreeCreations[creationId]
    ? 'stop'
    : !preparedTarget.environmentId
      ? 'proceed'
      : await gateVmCreateOnEnvironmentCheck(
          creationId,
          preparedTarget.environmentId,
          preparedTarget.setup.repo.path,
          cloudEnvironmentCheckContext(recipe, request, preparedTarget)
        )
  notePhase(creationId, gate === 'proceed' ? 'env-check-end' : 'failed')
  if (
    gate !== 'proceed' ||
    !(await gateCloudCreateBeforeWorkspace(creationId, recipe, preparedTarget.environmentId))
  ) {
    await cleanupEphemeralVmRuntimeForFailedCreate(preparedRequest, creationId)
    if (gate === 'restart') {
      await restartVmCreate(creationId)
    }
    return null
  }
  useAppStore.getState().updatePendingWorktreeCreation(creationId, {
    phase: 'fetching',
    request: preparedRequest
  })
  notePhase(creationId, 'workspace-create-start')
  return preparedRequest
}

/** The composer's per-repo base branches under the sandbox's member ids (none chosen: each repo's default). */
function taskFolderBaseBranches(
  plan: NonNullable<ReturnType<typeof cloudTaskFolderPlan>>,
  request: WorktreeCreationRequest
): Pick<WorktreeCreationRequest, 'memberBaseBranches'> {
  return { memberBaseBranches: cloudTaskFolderMemberBaseBranches(plan, request.memberBaseBranches) }
}

function getEphemeralVmPortableBaseSelection(
  request: WorktreeCreationRequest
): Pick<WorktreeCreationRequest, 'baseBranch' | 'compareBaseRef'> {
  const keepBaseBranch =
    request.linkedPR !== undefined ||
    request.linkedGitLabMR !== undefined ||
    request.linkedBitbucketPR !== undefined ||
    request.linkedAzureDevOpsPR !== undefined ||
    request.linkedGiteaPR !== undefined ||
    Boolean(request.compareBaseRef) ||
    Boolean(request.pushTarget) ||
    Boolean(request.branchNameOverride)
  if (keepBaseBranch) {
    return {
      ...(request.baseBranch ? { baseBranch: request.baseBranch } : {}),
      ...(request.compareBaseRef ? { compareBaseRef: request.compareBaseRef } : {})
    }
  }
  // A fresh VM checkout may lack source local/pinned branches; use its default unless the user chose a provider-backed start point.
  return { baseBranch: undefined, compareBaseRef: undefined }
}

export async function attachEphemeralVmRuntimeToWorkspace(
  request: WorktreeCreationRequest,
  workspaceId: string
): Promise<void> {
  if (!request.ephemeralVmRuntimeId || request.ephemeralVmCheckoutMode === 'provisioned-root') {
    return
  }
  try {
    await window.api.ephemeralVm.attachWorkspace({
      runtimeId: request.ephemeralVmRuntimeId,
      workspaceId
    })
    if (request.ephemeralVmRuntimeEnvironmentId) {
      void useAppStore
        .getState()
        .refreshRuntimeEnvironmentStatus(request.ephemeralVmRuntimeEnvironmentId, undefined, {
          force: true
        })
    }
  } catch (error) {
    console.error('Failed to attach ephemeral VM runtime to workspace:', error)
  }
}

function resolvePortableEphemeralVmProjectId(repo: Repo | undefined): string | null {
  if (!repo) {
    return null
  }
  // Reuse canonical github: identity but reject git:/repo: fallbacks to retain non-GitHub null behavior.
  const key = getProjectIdentityKey(repo)
  return key.startsWith('github:') ? key : null
}

/** A VM cleaned up stays out of the sidebar; one that could not be is shown again so the user can remove it. */
export async function cleanupEphemeralVmRuntimeForFailedCreate(
  request: WorktreeCreationRequest,
  creationId: string
): Promise<void> {
  const cleanedUp = await cleanupFailedEphemeralVmWorkspace(request, {
    deleteProjectHostSetup: (setupId, hostId) =>
      useAppStore.getState().deleteProjectHostSetup({ setupId, hostId }),
    cleanupRuntime: (runtimeId) => window.api.ephemeralVm.cleanup({ runtimeId }),
    reportSetupError: (error) =>
      console.error('Failed to remove provisioned-root project setup:', error),
    reportRuntimeError: (error) =>
      console.error(
        'Failed to clean up ephemeral VM runtime after workspace creation failed:',
        error
      )
  })
  settleVmCreateCheckoutAfterCleanup(creationId, cleanedUp)
}

export function getProvisionedRootSparseCheckoutError(): string {
  return translate(
    'auto.lib.ephemeralVmWorktreeCreation.sparseCheckoutUnsupported',
    'Provisioned-root recipes do not support sparse checkout.'
  )
}
