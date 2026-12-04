import { translate } from '@/i18n/i18n'
import { launchAgentInWebHostTab } from '@/lib/agent-session/launch/new-tab/launch-agent-web-host-tab'
import { seedNativeChatLaunchDraftForAgentTab } from '@/lib/agent-session/launch/prompt/agent-launch-prompt-delivery'
import { adoptAgentSessionLaunchVerdict } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import type { StructuredLaunchTerminal } from '@/lib/agent-session/launch/structured-agent-session-launch-admission'
import { beginStructuredAgentSessionProvisionalLaunch } from '@/lib/agent-session/structured-agent-session-provisional-tab'
import { ensureWorktreeHasInitialTerminal } from '@/lib/workspace/activation/initial-surface/worktree-initial-terminal-seeding'
import { ensureAgentStartupInTerminal } from '@/lib/workspace/creation/new-workspace'
import { mountCreatedWorktreeStartupTabsInBackground } from '@/lib/workspace/creation/worktree-creation-background-mount'
import type { WorktreeStartupPayload } from '@/lib/workspace/creation/worktree-startup-payload'
import { ensureWebRuntimeWorktreeTerminalAfterWake } from '@/runtime/hosted-terminals/restoration/web-runtime-worktree-terminal-after-wake'
import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { OwnershipWorktreeCreationLaunchPayload } from '../../../../shared/window-ownership/window-ownership-contracts'

export type OwnerLaunchExecutionOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string }

function buildWorktreeCreationPayloadStartup(
  payload: OwnershipWorktreeCreationLaunchPayload
): WorktreeStartupPayload | undefined {
  const plan = payload.startupPlan
  if (!plan || !payload.agent) {
    return undefined
  }
  const freshAgentLaunch = !payload.ephemeralVmRecipe
    ? {
        ...payload.launchInputs,
        prompt: payload.launchDraftPrompt ?? payload.quickPrompt,
        promptDelivery: payload.launchDraftPrompt ? ('draft' as const) : ('auto-submit' as const),
        recovery: true as const,
        legacy: () => ({
          startupPlan: plan,
          pasteDraftAfterLaunch: plan.draftPrompt ?? plan.followupPrompt ?? null,
          submitPastedPrompt: Boolean(plan.followupPrompt)
        })
      }
    : undefined
  const launchToken = payload.launchToken ?? plan.launchToken
  return {
    command: plan.launchCommand,
    ...(freshAgentLaunch ? { freshAgentLaunch } : {}),
    ...(plan.env ? { env: plan.env } : {}),
    launchConfig: plan.launchConfig,
    ...(launchToken ? { launchToken } : {}),
    launchAgent: payload.agent,
    ...(plan.draftPrompt ? { draftPrompt: plan.draftPrompt } : {}),
    ...(plan.startupCommandDelivery ? { startupCommandDelivery: plan.startupCommandDelivery } : {}),
    ...(payload.agent === 'command-code' && payload.quickPrompt.trim().length > 0
      ? { initialAgentStatus: { agent: payload.agent, prompt: payload.quickPrompt.trim() } }
      : {}),
    ...(payload.quickTelemetry ? { telemetry: payload.quickTelemetry } : {})
  }
}

function openDeclinedTerminalForCreationPayload(
  worktreeId: string,
  hostId: ExecutionHostId,
  payload: OwnershipWorktreeCreationLaunchPayload,
  host: RuntimeClientTarget
): StructuredLaunchTerminal {
  const startup = buildWorktreeCreationPayloadStartup(payload)
  if (host.kind === 'environment' && payload.agent) {
    const completion = launchAgentInWebHostTab({
      ...(startup?.freshAgentLaunch ?? payload.launchInputs),
      submitFollowup: true,
      agent: payload.agent,
      environmentId: host.environmentId,
      worktreeId,
      prompt: payload.launchDraftPrompt ?? payload.quickPrompt,
      promptDelivery: payload.launchDraftPrompt ? 'draft' : 'auto-submit',
      activate: false,
      selectWorktree: false
    })
    return {
      opened: true,
      completion,
      promptDeliveryResult: completion.then(({ delivered, failureNotified }) => ({
        delivered,
        failureNotified
      }))
    }
  }
  if (!startup) {
    return { opened: false }
  }
  const tabId = ensureWorktreeHasInitialTerminal(
    useAppStore.getState(),
    worktreeId,
    startup,
    payload.setup,
    payload.issueCommand,
    payload.defaultTabs,
    {
      activateCreatedTabs: false,
      executionHostId: hostId,
      createNewTerminalForStartup: true
    }
  )
  mountCreatedWorktreeStartupTabsInBackground(worktreeId)
  return { opened: tabId !== null }
}

export function executeWorktreeCreationLaunch(
  worktreeId: string,
  hostId: ExecutionHostId,
  payload: OwnershipWorktreeCreationLaunchPayload
): OwnerLaunchExecutionOutcome {
  if (payload.structuredLaunch && payload.agent) {
    const promptAttachments = payload.heldChatAttachments?.map(({ path, connectionId }) => ({
      path,
      previewUri: '',
      ...(connectionId ? { connectionId } : {})
    }))
    const plan = adoptAgentSessionLaunchVerdict({
      route: 'structured-native-chat',
      requestId: payload.creationId,
      agent: payload.agent,
      worktreeId,
      ...(promptAttachments?.length || payload.heldChatSkills?.length
        ? { requestedSurface: 'chat' as const }
        : {}),
      ...(payload.launchInputs?.sessionOptions
        ? { launchOptions: payload.launchInputs.sessionOptions }
        : {}),
      ...(payload.launchInputs?.chatSessionOptions !== undefined
        ? { chatLaunchOptions: payload.launchInputs.chatSessionOptions }
        : {}),
      prompt: payload.launchDraftPrompt ?? payload.quickPrompt,
      ...(promptAttachments?.length ? { promptAttachments } : {}),
      ...(payload.heldChatSkills?.length ? { promptSkills: payload.heldChatSkills } : {}),
      ...(payload.promptDelivery ? { promptDelivery: payload.promptDelivery } : {})
    })
    const launch = beginStructuredAgentSessionProvisionalLaunch({
      plan,
      hooks: {},
      target: { worktreeId },
      declinedTerminal: { agentArgs: payload.launchInputs?.agentArgs },
      onHostDeclined: (host) =>
        openDeclinedTerminalForCreationPayload(worktreeId, hostId, payload, host)
    })
    if (!launch) {
      return {
        ok: false,
        message: translate(
          'ownership.launchAgent.chatOpenFailed',
          'Could not open the agent chat session.'
        )
      }
    }
    return { ok: true }
  }

  const startup = buildWorktreeCreationPayloadStartup(payload)
  const setupIsOnlySurface = payload.setupOnly === true && payload.setup !== undefined
  const callerProvidesSurface = payload.agent !== null || setupIsOnlySurface
  const primaryTabId = ensureWorktreeHasInitialTerminal(
    useAppStore.getState(),
    worktreeId,
    startup,
    payload.setup,
    payload.issueCommand,
    payload.defaultTabs,
    {
      executionHostId: hostId,
      worktreeCreationId: payload.creationId,
      ...(callerProvidesSurface ? { callerProvidesSurface: true } : {}),
      ...(startup ? { createNewTerminalForStartup: true } : {})
    }
  )
  mountCreatedWorktreeStartupTabsInBackground(worktreeId)
  const startupAccepted = ensureWebRuntimeWorktreeTerminalAfterWake(worktreeId, {
    startup,
    agent: payload.agent,
    activate: false,
    unknownHostCountIsEmpty: true
  })
  if (payload.agent && !primaryTabId && !startupAccepted) {
    return {
      ok: false,
      message: translate(
        'ownership.launchAgent.terminalCreateFailed',
        'Could not create the agent terminal.'
      )
    }
  }
  if (payload.launchDraftPrompt && primaryTabId && payload.agent) {
    seedNativeChatLaunchDraftForAgentTab({
      tabId: primaryTabId,
      agent: payload.agent,
      text: payload.launchDraftPrompt
    })
  }
  if (payload.startupPlan && (!payload.isPairedHost || payload.ephemeralVmRecipe)) {
    void ensureAgentStartupInTerminal({
      worktreeId,
      primaryTabId,
      startup: payload.startupPlan
    })
  }
  return { ok: true }
}
