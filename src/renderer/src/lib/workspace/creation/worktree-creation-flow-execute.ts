import { prepareWorktreeCreationHooks, setupCreateArgs } from './worktree-creation-hook-preparation'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import {
  attachEphemeralVmRuntimeToWorkspace,
  cleanupEphemeralVmRuntimeForFailedCreate,
  prepareRequestForCreate
} from '@/lib/workspace/creation/ephemeral-vm-worktree-creation'
import { getProvisionedRootCreateOptions } from '@/lib/workspace/creation/provisioned-root-create-options'
import { releaseVmCreateCheckout } from '@/runtime/ephemeral-vm/vm-create-hidden-checkouts'
import { formatWorkspaceCreateError } from '@/lib/workspace/creation/workspace-create-error-format'
import { handOverCreatedWorktreeWithToast } from '@/lib/workspace/creation/hand-over-created-worktree'
import type { CreatedWorktreeResult } from '@/store/slices/worktrees/create/worktree-create-payload'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import { resolveBackendDraftStartup } from '@/lib/workspace/creation/worktree-draft-startup-view-mode'
import {
  recoverWorktreeLegacyPreparation,
  hostPlannableAgentLaunch,
  worktreeCreationAgentLaunchOptions,
  windowStartupAfterCreate
} from '@/lib/workspace/creation/worktree-creation-host-agent-launch'
import { completeWorktreeCreation } from '@/lib/workspace/creation/worktree-creation-completion'
import {
  isCreatedWorkspaceInView,
  showWorktreeCreationError
} from '@/lib/workspace/creation/worktree-creation-surface'
import { resolveCreatedWorkspaceOtherOwner } from '@/runtime/window-ownership/window-ownership-created-elsewhere-toast'
import { claimCreatedWorkspaceInCurrentWindow } from '@/lib/workspace/ownership/claim-created-in-window'
import {
  currentWindowKey,
  isSecondarySidebarWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { isDirectUserPairedRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { dispatchWorktreeCreationInOwnerWindow } from '@/lib/workspace/creation/worktree-creation-cross-window-launch'
import { whenOrcaIsHere } from '@/runtime/orca-away/orca-away-status'
import { launchCreatedWorktreeInWindow } from '@/lib/workspace/creation/worktree-creation-flow-launch'
import {
  finishSetupBeforeChat,
  keepsWorkspaceForChat
} from '@/lib/workspace/creation/worktree-creation-setup-before-chat'
import type { UISlice } from '@/store/slices/ui/ui-slice-contract'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

export async function executeWorktreeCreation(
  creationId: string,
  request: WorktreeCreationRequest,
  originView: UISlice['activeView'] = 'terminal'
): Promise<void> {
  await new Promise<void>((resolve) => {
    whenOrcaIsHere(resolve)
  })
  if (!useAppStore.getState().pendingWorktreeCreations[creationId]) {
    return
  }
  const trustedRequest = request.hookPreparation
    ? await prepareWorktreeCreationHooks(creationId, request)
    : request
  const preparedRequest =
    trustedRequest && (await prepareRequestForCreate(creationId, trustedRequest))
  if (!preparedRequest) {
    return
  }

  // Checkout may run on another host. It must not start a terminal while the user can still choose Chat.
  const deferAgentLaunch =
    preparedRequest.agentLaunchRoute === 'structured-native-chat' || preparedRequest.canSwitchToChat
  const creationHostId =
    preparedRequest.workspaceRunContext?.hostId ?? preparedRequest.executionHostId
  const hostAgentLaunch = deferAgentLaunch ? undefined : hostPlannableAgentLaunch(preparedRequest)
  let result: CreatedWorktreeResult
  try {
    const provisionedRoot = getProvisionedRootCreateOptions(preparedRequest)
    const backendStartup =
      provisionedRoot || deferAgentLaunch ? undefined : resolveBackendDraftStartup(preparedRequest)
    result = await useAppStore.getState().createWorktree({
      repoId: preparedRequest.repoId,
      name: preparedRequest.name,
      baseBranch: preparedRequest.baseBranch,
      setupDecision: preparedRequest.setupDecision,
      sparseCheckout: preparedRequest.sparseCheckout,
      telemetrySource: preparedRequest.telemetrySource,
      displayName: preparedRequest.displayName,
      linkedIssue: preparedRequest.linkedIssue,
      linkedPR: preparedRequest.linkedPR,
      pushTarget: preparedRequest.pushTarget,
      createdWithAgent: isTuiAgent(preparedRequest.agent) ? preparedRequest.agent : undefined,
      linkedLinearIssue: preparedRequest.linkedLinearIssue,
      branchNameOverride: preparedRequest.branchNameOverride,
      workspaceStatus: preparedRequest.workspaceStatus,
      linkedGitLabMR: preparedRequest.linkedGitLabMR,
      linkedGitLabIssue: preparedRequest.linkedGitLabIssue,
      startup: backendStartup,
      pendingFirstAgentMessageRename: preparedRequest.pendingFirstAgentMessageRename,
      creationId,
      linkedLinearIssueWorkspaceId: preparedRequest.linkedLinearIssueWorkspaceId,
      linkedLinearIssueOrganizationUrlKey: preparedRequest.linkedLinearIssueOrganizationUrlKey,
      linkedBitbucketPR: preparedRequest.linkedBitbucketPR,
      linkedAzureDevOpsPR: preparedRequest.linkedAzureDevOpsPR,
      linkedGiteaPR: preparedRequest.linkedGiteaPR,
      compareBaseRef: preparedRequest.compareBaseRef,
      options: {
        ...setupCreateArgs(preparedRequest),
        ...(preparedRequest.branchIntent ? { branchIntent: preparedRequest.branchIntent } : {}),
        memberBaseBranches: preparedRequest.memberBaseBranches,
        selectedGitMemberIds: preparedRequest.selectedGitMemberIds,
        ...(hostAgentLaunch ? { hostAgentLaunch } : {}),
        ...(deferAgentLaunch ? {} : worktreeCreationAgentLaunchOptions(preparedRequest)),
        executionHostId: creationHostId,
        ...(preparedRequest.nameWasGenerated ? { nameWasGenerated: true } : {}),
        ...(preparedRequest.displayNameKind
          ? { displayNameKind: preparedRequest.displayNameKind }
          : {}),
        ...(preparedRequest.linkedWorkItem !== undefined
          ? { linkedWorkItem: preparedRequest.linkedWorkItem }
          : {}),
        ...(preparedRequest.linkedTaskSourceContext !== undefined
          ? { linkedTaskSourceContext: preparedRequest.linkedTaskSourceContext }
          : {}),
        // Why: the remote host must own task-draft startup so its initial terminal is the agent, not an idle fallback shell.
        ...(!deferAgentLaunch &&
        !backendStartup &&
        preparedRequest.agent &&
        preparedRequest.launchDraftPrompt
          ? { startupDraft: preparedRequest.launchDraftPrompt }
          : {}),
        ...(provisionedRoot ? { provisionedRoot } : {}),
        ...(preparedRequest.parentWorktreeId
          ? { parentWorktreeId: preparedRequest.parentWorktreeId }
          : {}),
        submittedActiveWorkspace: preparedRequest.submittedActiveWorkspace,
        ...(preparedRequest.note ? { note: preparedRequest.note } : {})
      }
    })
  } catch (error) {
    // Missing entry means mid-flight user cancellation; stop silently instead of reporting dismissed work as failure.
    if (!useAppStore.getState().pendingWorktreeCreations[creationId]) {
      return
    }
    if (preparedRequest.ephemeralVmRuntimeId) {
      await cleanupEphemeralVmRuntimeForFailedCreate(preparedRequest, creationId)
    }
    if (recoverWorktreeLegacyPreparation(creationId, preparedRequest, error)) {
      return
    }
    verifyRefusingHost(creationHostId, error)
    showWorktreeCreationError(
      useAppStore.getState(),
      creationId,
      originView,
      formatWorkspaceCreateError(error),
      preparedRequest.ephemeralVmRecipe ? request : undefined
    )
    return
  }

  const worktree = result.worktree
  // Why: cancellation can race a successful backend adoption; clean up again after it settles so an adopted workspace cannot outlive its destroyed VM.
  if (!useAppStore.getState().pendingWorktreeCreations[creationId]) {
    if (preparedRequest.ephemeralVmRuntimeId) {
      await cleanupEphemeralVmRuntimeForFailedCreate(preparedRequest, creationId)
    }
    return
  }
  appStoreActions.updatePendingWorktreeCreation(creationId, { workspaceCreated: true })
  // The VM's checkout is now this workspace (or its project), so the sidebar may list it.
  releaseVmCreateCheckout(creationId)
  await attachEphemeralVmRuntimeToWorkspace(preparedRequest, worktree.id)

  // Remote/paired-server creates bypass local IPC claiming; claim into this workspace window before checking owner.
  let claimedIntoThisWorkspaceWindow = false
  const resolvedHostId =
    normalizeExecutionHostId(worktree.hostId ?? creationHostId) ?? LOCAL_EXECUTION_HOST_ID
  if (isSecondarySidebarWindow() && result.ownerWindowKey !== currentWindowKey()) {
    claimedIntoThisWorkspaceWindow = await claimCreatedWorkspaceInCurrentWindow({
      hostId: resolvedHostId,
      workspaceKey: worktree.id,
      instanceId: worktree.instanceId
    })
  }

  // Take the final choice and close the switch in one turn, before either window launches.
  const pending = useAppStore.getState().pendingWorktreeCreations[creationId]
  if (!pending) {
    return
  }
  const launchRequest = preparedRequest.canSwitchToChat ? pending.request : preparedRequest
  // The launch applies the pending-chat harness pick, so the notice names that agent, not creation-time metadata.
  const pickedLaunchAgent = pending.chatLaunchPick?.agent ?? launchRequest.agent
  const hostPlannedUnconfirmed =
    result.hostPlannedStartup === true && result.startupTerminal?.spawned !== true
  // Hand over only after the launch started the agent: the bot's notice says its agents keep
  // running, and the pending card is gone so a cancel can no longer drop the launch.
  const handOverCreatedWorktreeToBot = async (
    launchedAgent: string | null | undefined
  ): Promise<void> => {
    if (!preparedRequest.handToBot) {
      return
    }
    await handOverCreatedWorktreeWithToast(
      worktree,
      preparedRequest.handToBot,
      launchedAgent ?? pickedLaunchAgent
    )
  }
  // A host that planned the startup without a terminal receipt may still be starting the agent,
  // so leave the hand-over to the user instead of treating it as a launch failure.
  const notifyHandToBotOnceAgentRuns = (): void => {
    if (!preparedRequest.handToBot) {
      return
    }
    toast.info(
      translate(
        'components.newWorkspace.handToBotOnceAgentRuns',
        '{{name}} was created. Once its agent is running, use Hand to bot from its menu.',
        { name: worktree.displayName }
      )
    )
  }
  if (launchRequest.canSwitchToChat) {
    appStoreActions.updatePendingWorktreeCreation(creationId, {
      request: { ...launchRequest, canSwitchToChat: false }
    })
  }
  const structuredLaunch = launchRequest.agentLaunchRoute === 'structured-native-chat'
  if (structuredLaunch) {
    result = await finishSetupBeforeChat(result, creationHostId)
    if (!(await keepsWorkspaceForChat(creationId, worktree.id, resolvedHostId))) {
      return
    }
  }
  const otherOwner = claimedIntoThisWorkspaceWindow
    ? null
    : resolveCreatedWorkspaceOtherOwner(result, creationHostId, {
        repoId: launchRequest.repoId,
        hasParentWorktree: Boolean(launchRequest.parentWorktreeId)
      })
  if (otherOwner) {
    const backendSpawned = result.startupTerminal?.spawned === true
    const windowStartup = windowStartupAfterCreate(creationId, launchRequest, result)
    const setupIsOnlySurface = launchRequest.setupOnly === true && result.setup !== undefined
    const defaultTabs = setupIsOnlySurface ? undefined : result.defaultTabs
    let launched = true
    let launchCompleted = !hostPlannedUnconfirmed
    let launchNeedsHint = hostPlannedUnconfirmed
    let launchTimedOut = false
    let launchedAgent: string | null | undefined = pickedLaunchAgent
    if (!backendSpawned && !result.hostPlannedStartup) {
      const dispatched = await dispatchWorktreeCreationInOwnerWindow({
        creationId,
        request: launchRequest,
        result,
        target: otherOwner,
        startupOpt: windowStartup.startup,
        defaultTabs,
        structuredLaunch,
        creationHostId
      })
      launched = dispatched.launched
      launchCompleted = dispatched.completed
      launchNeedsHint = dispatched.handOverHint
      launchTimedOut = dispatched.timedOut
      launchedAgent = dispatched.agent ?? pickedLaunchAgent
    }
    await completeWorktreeCreation({
      creationId,
      request: launchRequest,
      worktreeId: worktree.id,
      structuredLaunchAccepted: structuredLaunch,
      activation: false,
      primaryTabId: null,
      startupTerminalTabId: result.startupTerminal?.tabId,
      startupAgent: result.worktree.createdWithAgent ?? undefined,
      backendSpawned,
      hostPlannedStartup: result.hostPlannedStartup === true,
      focusOnCompletion: false,
      ownedElsewhere: true,
      keepsStartPageDraft: !launched
    })
    if (launched && launchCompleted) {
      await handOverCreatedWorktreeToBot(launchedAgent)
    } else if (launched && (launchNeedsHint || !structuredLaunch)) {
      notifyHandToBotOnceAgentRuns()
    } else if (!launched && launchTimedOut) {
      // The owner window may still be starting the agent; the generic timeout notice is not enough.
      notifyHandToBotOnceAgentRuns()
    }
    return
  }

  // Hand off only if this window owns the workspace and is still viewing creation/new workspace (#9944).
  const shouldActivateOnCompletion = isCreatedWorkspaceInView(
    useAppStore.getState(),
    creationId,
    worktree.id,
    originView
  )
  const launch = await launchCreatedWorktreeInWindow({
    creationId,
    request: launchRequest,
    result,
    creationHostId,
    shouldActivateOnCompletion
  })
  if (launch.completed) {
    await handOverCreatedWorktreeToBot(launch.agent)
  } else if (hostPlannedUnconfirmed || launch.handOverHint) {
    notifyHandToBotOnceAgentRuns()
  }
}

/** A refused request may beat host status there; one forced check lets the failed card offer Re-pair. */
function verifyRefusingHost(hostId: string | null | undefined, error: unknown): void {
  const host = hostId ? parseExecutionHostId(hostId) : null
  if (host?.kind !== 'runtime' || !(error instanceof RuntimeRpcCallError)) {
    return
  }
  const environment = useAppStore
    .getState()
    .runtimeEnvironments.find((entry) => entry.id === host.environmentId)
  // Managed, Connect and Relay hosts own their recovery; a forced check would bypass their backoff.
  if (
    error.code !== 'unauthorized' ||
    !environment ||
    !isDirectUserPairedRuntimeEnvironment(environment)
  ) {
    return
  }
  void window.api.runtimeEnvironments
    .getStatus({ selector: host.environmentId, timeoutMs: 10_000, force: true })
    .catch(() => null)
    .then(() => useAppStore.getState().readRuntimeHostStatusSnapshots())
    .catch(() => {})
}
