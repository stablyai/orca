import { useAppStore } from '@/store/index'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import type { ActivateAndRevealResult } from '@/lib/workspace/activation/worktree-activation-outcome'
import { ensureWorktreeHasInitialTerminal } from '@/lib/workspace/activation/initial-surface/worktree-initial-terminal-seeding'
import type { CreatedWorktreeResult } from '@/store/slices/worktrees/create/worktree-create-payload'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import { windowStartupAfterCreate } from '@/lib/workspace/creation/worktree-creation-host-agent-launch'
import {
  launchStructuredWorktreeSession,
  type WorktreeCreationStructuredSessionResult
} from '@/lib/workspace/creation/worktree-creation-structured-session'
import type { WorktreeCreationCrossWindowHandoff } from '@/lib/workspace/creation/worktree-creation-cross-window-input-sync'
import { findHostStartedSetupTab } from '@/lib/workspace/creation/worktree-creation-chat-tab-placement'
import { completeWorktreeCreation } from '@/lib/workspace/creation/worktree-creation-completion'
import { showWorktreeCreationReadyToast } from '@/lib/workspace/creation/worktree-creation-ready-toast'
import { seedBackgroundWorktreeCreationTerminals } from '@/lib/workspace/creation/worktree-creation-background-mount'
import { watchSeededAgentTerminalStart } from '@/lib/workspace/creation/worktree-creation-agent-terminal-start'
import { ensureWebRuntimeWorktreeTerminalAfterWake } from '@/runtime/hosted-terminals/restoration/web-runtime-worktree-terminal-after-wake'
import { prepareCreatedWorktreeActivation } from '@/lib/workspace/creation/worktree-creation-initial-tabs'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { OwnershipWorktreeCreationLaunchPayload } from '#shared/window-ownership/window-ownership-contracts'

export type CreatedWorktreeLaunchOutcome = {
  readonly ok: boolean
  readonly message?: string
  /** The launch confirmed the agent/session start (or had no agent to start) and closed the pending card. */
  readonly completed?: boolean
  /** The agent this launch actually froze, after any pending-chat harness switch. */
  readonly agent?: string | null
  /** The agent is not confirmed running; offer the manual Hand to bot action instead. */
  readonly handOverHint?: true
}

/**
 * Single launch path for a newly created worktree — called locally when the creator owns the
 * workspace, and by the owner window (with `shouldActivateOnCompletion: false`) on cross-window hand-off.
 */
export async function launchCreatedWorktreeInWindow(args: {
  readonly creationId: string
  readonly request: WorktreeCreationRequest
  readonly result: CreatedWorktreeResult
  readonly creationHostId?: ExecutionHostId
  readonly shouldActivateOnCompletion: boolean
  readonly crossWindowHandoff?: WorktreeCreationCrossWindowHandoff
}): Promise<CreatedWorktreeLaunchOutcome> {
  const {
    creationId,
    request: preparedRequest,
    result,
    creationHostId,
    shouldActivateOnCompletion,
    crossWindowHandoff
  } = args
  const worktree = result.worktree
  const onCreationHost = creationHostId ? { executionHostId: creationHostId } : {}
  const structuredLaunch = preparedRequest.agentLaunchRoute === 'structured-native-chat'
  const backendSpawned = result.startupTerminal?.spawned === true
  const windowStartup = windowStartupAfterCreate(creationId, preparedRequest, result)
  const startupOpt = windowStartup.startup
  const { agent, agentLaunchRoute } = preparedRequest
  const setupIsOnlySurface = preparedRequest.setupOnly === true && result.setup !== undefined
  const defaultTabs = setupIsOnlySurface ? undefined : result.defaultTabs

  let activation: ActivateAndRevealResult | false = false
  let primaryTabId: string | null = null
  let setupTabId: string | undefined
  if (shouldActivateOnCompletion && !structuredLaunch) {
    try {
      const prepared = prepareCreatedWorktreeActivation({
        creationId,
        request: preparedRequest,
        result,
        windowStartup,
        defaultTabs,
        setupIsOnlySurface,
        executionHostId: creationHostId
      })
      primaryTabId = prepared.primaryTabId
      activation = activateAndRevealWorktree(worktree.id, prepared.options)
      primaryTabId ??= activation === false ? null : activation.primaryTabId
    } catch (error) {
      console.error('worktree create: activate-and-reveal failed', worktree.id, error)
      const existingTabs = useAppStore.getState().tabsByWorktree[worktree.id] ?? []
      const launchAgent = startupOpt?.launchAgent ?? preparedRequest.agent
      const verifiedLaunchTabId =
        result.startupTerminal?.tabId ??
        (launchAgent ? existingTabs.find((tab) => tab.launchAgent === launchAgent)?.id : undefined)
      if (verifiedLaunchTabId && !primaryTabId) {
        primaryTabId = verifiedLaunchTabId
      } else if (!primaryTabId && (existingTabs.length === 0 || startupOpt)) {
        try {
          primaryTabId = ensureWorktreeHasInitialTerminal(
            useAppStore.getState(),
            worktree.id,
            startupOpt,
            result.setup,
            preparedRequest.issueCommand,
            defaultTabs,
            { ...onCreationHost, ...windowStartup.terminalOptions }
          )
        } catch (recoveryError) {
          console.error('worktree create: recovery seed failed', worktree.id, recoveryError)
        }
      }
      if (!backendSpawned) {
        try {
          ensureWebRuntimeWorktreeTerminalAfterWake(worktree.id, {
            startup: startupOpt,
            agent: isTuiAgent(windowStartup.agent) ? windowStartup.agent : null,
            unknownHostCountIsEmpty: true
          })
        } catch (recoveryError) {
          console.error('worktree create: after-wake recovery failed', worktree.id, recoveryError)
        }
      }
    }
  } else {
    primaryTabId = seedBackgroundWorktreeCreationTerminals({
      worktreeId: worktree.id,
      request: preparedRequest,
      result,
      windowStartup,
      defaultTabs,
      setupIsOnlySurface,
      structuredLaunch,
      backendSpawned,
      onCreationHost,
      activateCreatedTabs: Boolean(crossWindowHandoff),
      onSetupTabCreated: (tabId) => {
        setupTabId = tabId
      }
    })
    if (structuredLaunch) {
      setupTabId ??= findHostStartedSetupTab(worktree.id)
    }
  }

  // On this machine the renderer seeds a terminal-tui agent's terminal when the host did not
  // start it; hand over only after its pane reports a successful spawn. Remote hosts keep their
  // own receipt path (the renderer never owns that first spawn).
  const rendererAgentStart =
    !structuredLaunch &&
    agent &&
    isTuiAgent(agent) &&
    !backendSpawned &&
    !result.hostPlannedStartup &&
    (!creationHostId || creationHostId === 'local')
      ? watchSeededAgentTerminalStart(worktree.id, agent)
      : null

  let structuredLaunchAccepted = structuredLaunch
  let structuredLaunchStarted = true
  let launchedAgent: string | null = preparedRequest.agent ?? null
  if (agentLaunchRoute === 'structured-native-chat' && agent) {
    let structuredSession: WorktreeCreationStructuredSessionResult | null = null
    try {
      structuredSession = await launchStructuredWorktreeSession({
        creationId,
        request: preparedRequest,
        agentLaunchRoute,
        worktreeId: worktree.id,
        shouldActivateOnCompletion,
        activation,
        primaryTabId,
        ...(setupTabId ? { setupTabId } : {}),
        ...(crossWindowHandoff ? { crossWindowHandoff } : {})
      })
    } catch (error) {
      console.error('worktree create: structured session launch failed', worktree.id, error)
      if (crossWindowHandoff) {
        return {
          ok: false,
          message: error instanceof Error ? error.message : undefined
        }
      }
      structuredLaunchStarted = false
    }
    if (structuredSession) {
      structuredLaunchAccepted = structuredSession.accepted
      activation = structuredSession.activation
      primaryTabId = structuredSession.primaryTabId
      structuredLaunchStarted = structuredSession.started
      launchedAgent = structuredSession.agent ?? launchedAgent
      if (structuredSession.cancelled || structuredSession.retainedInput) {
        return { ok: true, completed: false, agent: launchedAgent }
      }
      if (crossWindowHandoff && (!structuredSession.accepted || !structuredSession.started)) {
        return { ok: false, agent: launchedAgent }
      }
    }
  }

  if (!crossWindowHandoff && !shouldActivateOnCompletion) {
    showWorktreeCreationReadyToast(worktree, creationHostId, creationId, preparedRequest)
  }

  await completeWorktreeCreation({
    creationId,
    request: preparedRequest,
    worktreeId: worktree.id,
    structuredLaunchAccepted,
    activation,
    primaryTabId,
    startupTerminalTabId: result.startupTerminal?.tabId,
    startupAgent: result.worktree.createdWithAgent ?? undefined,
    backendSpawned,
    hostPlannedStartup: result.hostPlannedStartup === true,
    focusOnCompletion: shouldActivateOnCompletion,
    ...(crossWindowHandoff ? { skipRemovePending: true } : {})
  })
  const hostPlannedUnconfirmed = result.hostPlannedStartup === true && !backendSpawned
  const agentSpawnConfirmed = rendererAgentStart === null ? true : await rendererAgentStart
  return {
    ok: true,
    completed: structuredLaunchStarted && !hostPlannedUnconfirmed && agentSpawnConfirmed,
    agent: launchedAgent,
    ...(hostPlannedUnconfirmed || (rendererAgentStart !== null && !agentSpawnConfirmed)
      ? { handOverHint: true as const }
      : {})
  }
}

/** Reconstruct the WorktreeCreationRequest shape from a cross-window payload and run the same launch flow. */
export async function launchCreatedWorktreeFromCrossWindowPayload(
  worktreeId: string,
  hostId: ExecutionHostId,
  payload: OwnershipWorktreeCreationLaunchPayload
): Promise<CreatedWorktreeLaunchOutcome> {
  const known = useAppStore.getState().getKnownWorktreeById(worktreeId, hostId)
  const startupPlan = payload.startupPlan
    ? payload.launchToken && !payload.startupPlan.launchToken
      ? { ...payload.startupPlan, launchToken: payload.launchToken }
      : payload.startupPlan
    : null
  const request: WorktreeCreationRequest = {
    repoId: payload.repoId,
    executionHostId: hostId,
    name: known?.displayName ?? worktreeId,
    setupDecision: 'inherit',
    agent: payload.agent,
    ...(payload.agentLaunchRoute ? { agentLaunchRoute: payload.agentLaunchRoute } : {}),
    ...(payload.requestedSurface ? { requestedSurface: payload.requestedSurface } : {}),
    ...(payload.launchInputs ? { launchInputs: payload.launchInputs } : {}),
    ...(payload.terminalCommand ? { startup: { command: payload.terminalCommand } } : {}),
    ...(payload.issueCommand ? { issueCommand: payload.issueCommand } : {}),
    pendingFirstAgentMessageRename: false,
    note: '',
    startupPlan,
    quickPrompt: payload.quickPrompt,
    ...(payload.launchDraftPrompt ? { launchDraftPrompt: payload.launchDraftPrompt } : {}),
    ...(payload.promptDelivery ? { promptDelivery: payload.promptDelivery } : {}),
    quickTelemetry: payload.quickTelemetry ?? null,
    ...(payload.setupOnly ? { setupOnly: true } : {}),
    ...(payload.ephemeralVmRecipe
      ? {
          ephemeralVmRecipe: {
            sourceRepoId: payload.repoId,
            recipeId: '',
            projectId: payload.repoId
          }
        }
      : {})
  }
  const result: CreatedWorktreeResult = {
    worktree: known ?? {
      id: worktreeId,
      repoId: payload.repoId,
      hostId,
      path: '',
      head: '',
      branch: '',
      isBare: false,
      isMainWorktree: false,
      displayName: worktreeId,
      comment: '',
      linkedIssue: null,
      linkedLinearIssue: null,
      linkedPR: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0,
      ...(isTuiAgent(payload.agent) ? { createdWithAgent: payload.agent } : {})
    },
    ...(payload.setup ? { setup: payload.setup } : {}),
    ...(payload.defaultTabs ? { defaultTabs: payload.defaultTabs } : {})
  }
  return await launchCreatedWorktreeInWindow({
    creationId: payload.creationId,
    request,
    result,
    creationHostId: hostId,
    shouldActivateOnCompletion: false,
    crossWindowHandoff: {
      hasPendingChatInput: payload.hasPendingChatInput,
      heldChatAttachments: payload.heldChatAttachments,
      heldChatSkills: payload.heldChatSkills,
      stagedAttachmentPaths: payload.stagedAttachmentPaths,
      composerDraft: payload.composerDraft,
      queuedChatMessages: payload.queuedChatMessages,
      inputStagedAttachmentPaths: payload.inputStagedAttachmentPaths
    }
  })
}
