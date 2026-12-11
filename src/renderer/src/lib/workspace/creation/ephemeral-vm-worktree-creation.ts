import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { prepareEphemeralVmWorkspaceTarget } from '@/runtime/ephemeral-vm/ephemeral-vm-workspace-target'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import { getProjectIdentityKey } from '../../../../../shared/project/host-setup/project-host-setup-projection'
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
  const pinSourceRef = recipe.checkoutMode !== 'provisioned-root' && recipe.pinSourceRef === true
  if (
    pinSourceRef &&
    (request.branchIntent === 'open-existing' ||
      request.branchIntent === 'open-existing-v2' ||
      Object.keys(request.memberBaseBranches ?? {}).length > 0)
  ) {
    store.updatePendingWorktreeCreation(creationId, {
      status: 'error',
      error: translate(
        'auto.lib.ephemeralVmWorktreeCreation.pinnedSourceRequiresNewBranch',
        'This VM recipe requires a new branch and does not support per-repository base overrides.'
      )
    })
    return null
  }
  if (recipe.checkoutMode === 'provisioned-root' && request.sparseCheckout) {
    store.updatePendingWorktreeCreation(creationId, {
      status: 'error',
      error: getProvisionedRootSparseCheckoutError()
    })
    return null
  }
  store.updatePendingWorktreeCreation(creationId, {
    phase: 'provisioning-vm',
    provisioningLog: ''
  })
  const unsubscribeProvisionEvents = window.api.ephemeralVm.onProvisionEvent?.((event) => {
    if (event.provisionId !== creationId || event.stream !== 'stderr') {
      return
    }
    appendProvisioningLog(creationId, event.chunk)
  })
  let preparedTarget: Awaited<ReturnType<typeof prepareEphemeralVmWorkspaceTarget>>
  try {
    const sourceRepo = store.repos.find((repo) => repo.id === recipe.sourceRepoId)
    preparedTarget = await prepareEphemeralVmWorkspaceTarget({
      repoId: recipe.sourceRepoId,
      recipeId: recipe.recipeId,
      projectId: resolvePortableEphemeralVmProjectId(sourceRepo) ?? recipe.projectId,
      workspaceName: request.name,
      pinSourceRef,
      ...(recipe.checkoutMode === 'provisioned-root' || pinSourceRef
        ? {
            branch: request.branchNameOverride ?? request.name,
            ...(request.baseBranch ? { ref: request.baseBranch } : {})
          }
        : {}),
      provisionId: creationId,
      setupExistingFolder: async (args) => {
        const setup = await store.setupProjectExistingFolder(args)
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
    if (!useAppStore.getState().pendingWorktreeCreations[creationId]) {
      return null
    }
    useAppStore.getState().updatePendingWorktreeCreation(creationId, {
      status: 'error',
      error: preparedTarget.error
    })
    if (useAppStore.getState().activePendingCreationId !== creationId) {
      toast.error(preparedTarget.error)
    }
    return null
  }
  appendProvisioningWarnings(creationId, preparedTarget.warnings)
  if (preparedTarget.environmentId) {
    // Why: the VM's first connect may have just deployed this server; host badges and removal read it.
    try {
      useAppStore.getState().setRuntimeEnvironments(await window.api.runtimeEnvironments.list())
    } catch {
      // A stale catalog only delays host badges; removal re-reads it.
    }
  }
  const preparedRequest: WorktreeCreationRequest = {
    ...request,
    repoId: preparedTarget.setup.repo.id,
    ...(preparedTarget.checkoutMode === 'provisioned-root'
      ? { baseBranch: request.baseBranch, compareBaseRef: request.compareBaseRef }
      : preparedTarget.expectedRefHead
        ? {
            baseBranch: preparedTarget.expectedRefHead,
            branchIntent: request.branchIntent === 'create-exact' ? 'create-exact' : 'create-new'
          }
        : getEphemeralVmPortableBaseSelection(request)),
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
  const proceed =
    Boolean(useAppStore.getState().pendingWorktreeCreations[creationId]) &&
    (!preparedTarget.environmentId ||
      (await gateVmCreateOnEnvironmentCheck(
        creationId,
        preparedTarget.environmentId,
        preparedTarget.setup.repo.path
      )))
  if (!proceed) {
    await cleanupEphemeralVmRuntimeForFailedCreate(preparedRequest, creationId)
    return null
  }
  useAppStore.getState().updatePendingWorktreeCreation(creationId, {
    phase: 'fetching',
    request: preparedRequest
  })
  return preparedRequest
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
