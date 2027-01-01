import { isPendingCreationInFront } from '@/lib/workspace/creation/worktree-creation-surface'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { prepareEphemeralVmWorkspaceTarget } from '@/runtime/ephemeral-vm/ephemeral-vm-workspace-target'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import {
  getProjectIdentityKey,
  isRepoKeyedProjectId,
  isProjectRemoteIdentityPending
} from '#shared/project/host-setup/project-host-setup-projection'
import type { Repo } from '#shared/repository/repo-types'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { agentCopyIdFromLaunchOptions } from '#shared/agent-launch/catalog/agent-copies'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { hasExplicitTuiLaunchCommand } from '#shared/agent-launch/startup/tui-agent-launch-command-override'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '#shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import {
  AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY,
  AGENT_SESSION_CREATE_OPTIONS_MODE_RUNTIME_CAPABILITY
} from '#shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { AGENT_SESSION_PERMISSION_OWN_RUNTIME_CAPABILITY } from '#shared/agent-session/options/permissions/agent-session-permission-modes-capability'
import {
  structuredLaunchRequestedOptions,
  structuredLaunchSeedOptions
} from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { HOST_ANSWER_WAIT_MS } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-host-agents'
import {
  hostCapabilitiesFrom,
  type AgentLaunchRouteArgs
} from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import {
  awaitStructuredRouteHostAnswer,
  resolveAgentSessionLaunchRoute
} from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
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
import { ensureHooksApproved } from '@/runtime/repo-hooks/ensure-hooks-confirmed'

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
  if (isRepoKeyedProjectId(projectId)) {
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
    provisioningLog: ''
  })
  const unsubscribeProvisionEvents = window.api.ephemeralVm.onProvisionEvent?.((event) => {
    if (event.provisionId !== creationId || event.stream !== 'stderr') {
      return
    }
    appendProvisioningLog(creationId, event.chunk)
  })
  let activeRecipe = recipe
  let preparedTarget: Awaited<ReturnType<typeof prepareEphemeralVmWorkspaceTarget>>
  const runProvision = (approvedRecipeHash?: string) =>
    prepareEphemeralVmWorkspaceTarget({
      repoId: activeRecipe.sourceRepoId,
      recipeId: activeRecipe.recipeId,
      projectId,
      workspaceName: request.name,
      ...(activeRecipe.checkoutMode === 'provisioned-root'
        ? {
            branch: request.branchNameOverride ?? request.name,
            ...(request.baseBranch ? { ref: request.baseBranch } : {})
          }
        : {}),
      provisionId: creationId,
      ...(approvedRecipeHash ? { approvedRecipeHash } : {}),
      setupExistingFolder: async (args) => {
        const setup = await store.setupProjectExistingFolder(args)
        if (setup) {
          // Why: until the create adopts it, the VM's primary checkout is not a workspace; the pending row stands for it.
          hideVmCreateCheckout(creationId, { repoId: setup.repo.id, path: setup.repo.path })
        }
        return setup
      }
    })
  try {
    preparedTarget = await runProvision(activeRecipe.approvedRecipeHash)
    if (!preparedTarget.ok && preparedTarget.errorCode === 'recipeTrustMismatch') {
      const isCancelled = (): boolean =>
        !useAppStore.getState().pendingWorktreeCreations[creationId]
      const approval = await ensureHooksApproved(
        useAppStore.getState,
        activeRecipe.sourceRepoId,
        'vmRecipe',
        'local',
        undefined,
        isCancelled,
        undefined,
        undefined,
        'vm'
      )
      if (!isCancelled() && approval.decision === 'run') {
        activeRecipe = {
          ...activeRecipe,
          ...(approval.approvedContentHash
            ? { approvedRecipeHash: approval.approvedContentHash }
            : {})
        }
        useAppStore.getState().updatePendingWorktreeCreation(creationId, {
          request: { ...request, ephemeralVmRecipe: activeRecipe }
        })
        preparedTarget = await runProvision(activeRecipe.approvedRecipeHash)
      }
    }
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
    if (!isPendingCreationInFront(useAppStore.getState(), creationId)) {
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
    ephemeralVmRecipe: activeRecipe,
    repoId: preparedTarget.setup.repo.id,
    ...(preparedTarget.checkoutMode === 'provisioned-root'
      ? { baseBranch: request.baseBranch, compareBaseRef: request.compareBaseRef }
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
  const routedRequest =
    proceed && preparedTarget.environmentId
      ? await withVmLaunchRoute(
          preparedRequest,
          preparedTarget.environmentId,
          preparedTarget.setup.setup.hostId
        )
      : preparedRequest
  if (!proceed || !useAppStore.getState().pendingWorktreeCreations[creationId]) {
    await cleanupEphemeralVmRuntimeForFailedCreate(preparedRequest, creationId)
    return null
  }
  useAppStore.getState().updatePendingWorktreeCreation(creationId, {
    phase: 'fetching',
    request: routedRequest
  })
  return routedRequest
}

/** Submit routed the agent before the VM existed; its server now says whether it can open the chosen chat. */
async function withVmLaunchRoute(
  request: WorktreeCreationRequest,
  environmentId: string,
  executionHostId: ExecutionHostId
): Promise<WorktreeCreationRequest> {
  const store = useAppStore.getState()
  const { agent } = request
  if (
    !agent ||
    !isTuiAgent(agent) ||
    !request.ephemeralVmRecipe?.preferChat ||
    needsDesktopAgentSetup(request, agent)
  ) {
    return request
  }
  if (!hostCapabilitiesFrom(readRuntimeStatuses(), executionHostId)) {
    await store.refreshRuntimeEnvironmentStatus(environmentId)
  }
  const launch: AgentLaunchRouteArgs = {
    agent,
    preferredSurface: 'chat',
    workspace: { kind: 'git-worktree', executionHostId }
  }
  await awaitStructuredRouteHostAnswer(useAppStore.getState(), launch, HOST_ANSWER_WAIT_MS)
  const agentLaunchRoute = resolveAgentSessionLaunchRoute(useAppStore.getState(), launch)
  if (agentLaunchRoute !== 'structured-native-chat') {
    return request
  }
  const { launchInputs } = request
  const chatSessionOptions = structuredLaunchRequestedOptions({
    explicit: structuredLaunchSeedOptions(useAppStore.getState().settings, agent, 'chat') ?? {},
    held: launchInputs?.chatSessionOptions ?? launchInputs?.sessionOptions ?? {}
  })
  // Without these the host drops the user's permission and runs its own default, often full access.
  const required = [
    AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY,
    AGENT_SESSION_CREATE_OPTIONS_MODE_RUNTIME_CAPABILITY,
    ...(chatSessionOptions?.[AGENT_CHAT_PERMISSION_MODE_OPTION_ID] === 'own'
      ? [AGENT_SESSION_PERMISSION_OWN_RUNTIME_CAPABILITY]
      : [])
  ]
  const capabilities = hostCapabilitiesFrom(readRuntimeStatuses(), executionHostId)
  if (!required.every((capability) => capabilities?.includes(capability))) {
    return request
  }
  return {
    ...request,
    agentLaunchRoute,
    requestedSurface: undefined,
    startup: undefined,
    // A declined chat opens a terminal, which reads only sessionOptions.
    launchInputs: { ...launchInputs, sessionOptions: chatSessionOptions, chatSessionOptions }
  }
}

/** A chat takes its env, command and arguments from the VM, which lacks the ones set on the desktop. */
function needsDesktopAgentSetup(request: WorktreeCreationRequest, agent: TuiAgent): boolean {
  const { settings } = useAppStore.getState()
  return (
    !!agentCopyIdFromLaunchOptions(
      request.launchInputs?.sessionOptions,
      request.launchInputs?.chatSessionOptions
    ) ||
    Object.keys(settings?.agentDefaultEnv?.[agent] ?? {}).length > 0 ||
    hasExplicitTuiLaunchCommand(settings, agent) ||
    Boolean(settings?.agentDefaultArgs?.[agent]?.trim() || request.launchInputs?.agentArgs?.trim())
  )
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

function getProvisionedRootSparseCheckoutError(): string {
  return translate(
    'auto.lib.ephemeralVmWorktreeCreation.sparseCheckoutUnsupported',
    'Provisioned-root recipes do not support sparse checkout.'
  )
}
