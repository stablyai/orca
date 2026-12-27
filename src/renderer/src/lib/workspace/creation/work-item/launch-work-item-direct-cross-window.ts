import { adoptAgentSessionLaunchVerdict } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import type { AgentSessionLaunchPlan } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import { openWorkspaceListUnlessAutoHidden } from '@/lib/workspace/sidebar-visibility/workspace-list-auto-hide'
import { ensureWorktreeHasInitialTerminal } from '@/lib/workspace/activation/initial-surface/worktree-initial-terminal-seeding'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import type { ActivateAndRevealResult } from '@/lib/workspace/activation/worktree-activation-outcome'
import { mountCreatedWorktreeStartupTabsInBackground } from '@/lib/workspace/creation/worktree-creation-background-mount'
import { buildDirectWorkItemStartupOpts } from '@/lib/workspace/creation/work-item/launch-work-item-direct-agent'
import * as routing from '@/lib/workspace/creation/work-item/launch-work-item-direct-agent-routing'
import {
  agentLaunchCommandErrorMessage,
  workspaceActivationErrorMessage
} from '@/lib/workspace/creation/work-item/launch-work-item-direct-messages'
import type { DirectWorkItemAgentLaunchPreparation } from '@/lib/workspace/creation/work-item/launch-work-item-direct-route-preparation'
import type { LaunchWorkItemDirectArgs } from '@/lib/workspace/creation/work-item/launch-work-item-direct-types'
import { ensureWebRuntimeWorktreeTerminalAfterWake } from '@/runtime/hosted-terminals/restoration/web-runtime-worktree-terminal-after-wake'
import {
  dispatchCreatedWorkspaceAgentLaunch,
  type CreatedWorkspaceOtherOwner
} from '@/runtime/window-ownership/window-ownership-created-elsewhere-toast'
import { useAppStore } from '@/store/index'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { OwnershipWorkItemDirectLaunchPayload } from '../../../../../../shared/window-ownership/window-ownership-contracts'
import type { CreateWorktreeResult } from '../../../../../../shared/worktree/create-types'
import type {
  WorktreeDefaultTabsLaunch,
  WorktreeSetupLaunch
} from '../../../../../../shared/worktree/creation/launch-types'

export type DirectWorkItemWindowLaunchOutcome = {
  readonly ok: boolean
  readonly message?: string
}

/**
 * Single launch path for a prepared direct work-item workspace — called with `activate: true`
 * locally and `activate: false` when handed off to the owning window.
 */
export function launchPreparedDirectWorkItemInWindow(args: {
  readonly worktreeId: string
  readonly executionHostId?: ExecutionHostId
  readonly activate: boolean
  readonly setup?: WorktreeSetupLaunch
  readonly defaultTabs?: WorktreeDefaultTabsLaunch
  readonly effectiveAgent: TuiAgent | null
  readonly structuredLaunch: boolean
  readonly plan: AgentSessionLaunchPlan | null
  readonly startupPlan: DirectWorkItemAgentLaunchPreparation['startupPlan']
  readonly draftLaunchedNatively: boolean
  readonly startupPlanFailed: boolean
  readonly draftContent: string
  readonly promptDelivery: 'draft' | 'submit-after-ready'
  readonly launchSource: LaunchWorkItemDirectArgs['launchSource']
  readonly agentArgs?: string | null
  readonly freshLaunchInputs?: DirectWorkItemAgentLaunchPreparation['freshLaunchInputs']
  readonly sessionOptionsYieldToAgentArgs?: true
  readonly launchPlatform?: LaunchWorkItemDirectArgs['launchPlatform']
  readonly isEnvironmentTarget: boolean
  readonly onFailureNotified?: () => void
  readonly reportFailure?: (message: string) => false
}): DirectWorkItemWindowLaunchOutcome {
  const startupOpts = args.structuredLaunch
    ? undefined
    : buildDirectWorkItemStartupOpts(args.effectiveAgent, args.startupPlan, args.launchSource, {
        ...args.freshLaunchInputs,
        prompt: args.draftContent,
        promptDelivery: args.promptDelivery,
        legacy: () => ({
          startupPlan: args.startupPlan,
          pasteDraftAfterLaunch: args.draftLaunchedNatively ? null : args.draftContent,
          submitPastedPrompt: args.promptDelivery !== 'draft'
        })
      })
  const activationHolder: { value: ActivateAndRevealResult | false } = { value: false }
  const prepareWorkspaceSurface = (): boolean => {
    if (args.activate) {
      activationHolder.value = activateAndRevealWorktree(args.worktreeId, {
        sidebarRevealBehavior: 'auto',
        setup: args.setup,
        defaultTabs: args.defaultTabs,
        ...(args.structuredLaunch ? { providesInitialSurface: true } : startupOpts)
      })
      return activationHolder.value !== false
    }
    const primaryTabId = ensureWorktreeHasInitialTerminal(
      useAppStore.getState(),
      args.worktreeId,
      args.structuredLaunch ? undefined : startupOpts?.startup,
      args.setup,
      undefined,
      args.defaultTabs,
      {
        ...(args.executionHostId ? { executionHostId: args.executionHostId } : {}),
        ...(args.structuredLaunch
          ? { callerProvidesSurface: true }
          : { createNewTerminalForStartup: Boolean(startupOpts?.startup) })
      }
    )
    mountCreatedWorktreeStartupTabsInBackground(args.worktreeId)
    const startupAccepted =
      !args.structuredLaunch && args.isEnvironmentTarget
        ? ensureWebRuntimeWorktreeTerminalAfterWake(args.worktreeId, {
            startup: startupOpts?.startup,
            agent: args.effectiveAgent ?? undefined,
            activate: false,
            unknownHostCountIsEmpty: true
          })
        : false
    activationHolder.value = { primaryTabId, startupAccepted }
    return true
  }
  const structuredResult = routing.beginDirectWorkItemStructuredLaunch({
    plan: args.plan,
    primaryTabId: null,
    beforeOpen: prepareWorkspaceSurface,
    declinedTerminal: {
      ...(args.agentArgs !== undefined ? { agentArgs: args.agentArgs } : {}),
      sessionOptionsYieldToAgentArgs: args.sessionOptionsYieldToAgentArgs,
      ...(args.launchPlatform ? { launchPlatform: args.launchPlatform } : {}),
      ...(args.launchSource ? { launchSource: args.launchSource } : {})
    }
  })
  if (!structuredResult.structuredLaunch) {
    prepareWorkspaceSurface()
  }
  const activation = activationHolder.value
  if (!activation) {
    // Report a workspace disappearing between create and activation rather than silently drop its draft.
    const message = workspaceActivationErrorMessage()
    args.reportFailure?.(message)
    return { ok: false, message }
  }
  if (args.activate) {
    openWorkspaceListUnlessAutoHidden(useAppStore.getState())
  }
  if (structuredResult.completed) {
    return { ok: true }
  }
  if (structuredResult.structuredLaunch && !args.activate) {
    return { ok: false }
  }
  if (args.isEnvironmentTarget && args.startupPlan && !args.startupPlanFailed) {
    // The seeded startup carries the prompt and token until the shared pane delivery owner attaches.
    if (
      routing.directWorkItemStartupAccepted(activation, args.startupPlan, args.startupPlanFailed)
    ) {
      return { ok: true }
    }
    const message = workspaceActivationErrorMessage()
    args.reportFailure?.(message)
    return { ok: false, message }
  }
  if (!args.activate && !activation.primaryTabId && !activation.startupAccepted) {
    return { ok: false, message: workspaceActivationErrorMessage() }
  }
  const ok = routing.finishDirectWorkItemPrompt({
    primaryTabId: activation.primaryTabId,
    effectiveAgent: args.effectiveAgent,
    promptDelivery: args.promptDelivery,
    draftContent: args.draftContent,
    startupPlan: args.startupPlan,
    draftLaunchedNatively: args.draftLaunchedNatively,
    startupPlanFailed: args.startupPlanFailed,
    onFailureNotified: args.onFailureNotified
  })
  return { ok }
}

/** Reconstruct the prepared direct work-item inputs from a cross-window payload and run the same launch flow. */
export function launchWorkItemDirectFromCrossWindowPayload(
  requestId: string,
  worktreeId: string,
  hostId: ExecutionHostId,
  payload: OwnershipWorkItemDirectLaunchPayload
): DirectWorkItemWindowLaunchOutcome {
  const structuredLaunch = payload.route === 'structured-native-chat'
  const plan = structuredLaunch
    ? adoptAgentSessionLaunchVerdict({
        route: 'structured-native-chat',
        requestId,
        agent: payload.agent,
        worktreeId,
        executionHostId: payload.executionHostId ?? hostId,
        ...(payload.requestedSurface ? { requestedSurface: payload.requestedSurface } : {}),
        ...(payload.launchOptions ? { launchOptions: payload.launchOptions } : {}),
        ...(payload.chatLaunchOptions !== undefined
          ? { chatLaunchOptions: payload.chatLaunchOptions }
          : {}),
        prompt: payload.prompt,
        promptDelivery: payload.promptDelivery
      })
    : null
  const freshLaunchInputs =
    payload.agentArgs !== undefined ||
    payload.actionAgentArgs !== undefined ||
    payload.sessionOptions ||
    payload.sessionOptionsYieldToAgentArgs ||
    payload.launchPlatform
      ? {
          ...(payload.agentArgs !== undefined ? { agentArgs: payload.agentArgs } : {}),
          ...(payload.actionAgentArgs !== undefined
            ? { actionAgentArgs: payload.actionAgentArgs }
            : {}),
          ...(payload.sessionOptions ? { sessionOptions: payload.sessionOptions } : {}),
          ...(payload.sessionOptionsYieldToAgentArgs
            ? { sessionOptionsYieldToAgentArgs: true as const }
            : {}),
          ...(payload.launchPlatform ? { launchPlatform: payload.launchPlatform } : {})
        }
      : undefined
  return launchPreparedDirectWorkItemInWindow({
    worktreeId,
    executionHostId: hostId,
    activate: false,
    setup: payload.setup,
    defaultTabs: payload.defaultTabs,
    effectiveAgent: payload.agent,
    structuredLaunch,
    plan,
    startupPlan: payload.startupPlan ?? null,
    draftLaunchedNatively: payload.draftLaunchedNatively === true,
    startupPlanFailed: false,
    draftContent: payload.prompt,
    promptDelivery: payload.promptDelivery,
    launchSource: payload.launchSource,
    agentArgs: payload.agentArgs,
    freshLaunchInputs,
    sessionOptionsYieldToAgentArgs: payload.sessionOptionsYieldToAgentArgs,
    launchPlatform: payload.launchPlatform,
    isEnvironmentTarget: payload.isEnvironmentTarget === true
  })
}

export async function dispatchWorkItemDirectInOwnerWindow(args: {
  readonly requestId: string
  readonly launchArgs: LaunchWorkItemDirectArgs
  readonly target: CreatedWorkspaceOtherOwner
  readonly result: Pick<CreateWorktreeResult, 'setup' | 'defaultTabs'>
  readonly launchPreparation: DirectWorkItemAgentLaunchPreparation
  readonly draftContent: string
  readonly promptDelivery: 'draft' | 'submit-after-ready'
  readonly isEnvironmentTarget: boolean
  readonly reportFailure: (message: string) => false
}): Promise<boolean> {
  const { launchPreparation, launchArgs, result } = args
  if (!launchPreparation.structuredLaunch && launchPreparation.startupPlanFailed) {
    return args.reportFailure(agentLaunchCommandErrorMessage())
  }
  if (!launchPreparation.effectiveAgent) {
    return true
  }
  const { plan, startupPlan, draftLaunchedNatively } = launchPreparation
  const dispatched = await dispatchCreatedWorkspaceAgentLaunch({
    requestId: args.requestId,
    target: args.target,
    recoverablePrompt: args.draftContent,
    payload: {
      kind: 'work-item-direct',
      repoId: launchArgs.repoId,
      agent: launchPreparation.effectiveAgent,
      route: launchPreparation.structuredLaunch ? 'structured-native-chat' : 'terminal-tui',
      prompt: args.draftContent,
      promptDelivery: args.promptDelivery,
      launchSource: launchArgs.launchSource,
      ...(result.setup ? { setup: result.setup } : {}),
      ...(result.defaultTabs ? { defaultTabs: result.defaultTabs } : {}),
      ...(plan?.requestedSurface ? { requestedSurface: plan.requestedSurface } : {}),
      ...(plan?.executionHostId ? { executionHostId: plan.executionHostId } : {}),
      ...(plan?.launchOptions ? { launchOptions: plan.launchOptions } : {}),
      ...(plan?.chatLaunchOptions !== undefined
        ? { chatLaunchOptions: plan.chatLaunchOptions }
        : {}),
      ...(launchPreparation.agentArgs !== undefined
        ? { agentArgs: launchPreparation.agentArgs }
        : {}),
      ...(launchPreparation.freshLaunchInputs?.actionAgentArgs !== undefined
        ? { actionAgentArgs: launchPreparation.freshLaunchInputs.actionAgentArgs }
        : {}),
      ...(launchPreparation.freshLaunchInputs?.sessionOptions
        ? { sessionOptions: launchPreparation.freshLaunchInputs.sessionOptions }
        : {}),
      ...(launchArgs.sessionOptionsYieldToAgentArgs
        ? { sessionOptionsYieldToAgentArgs: true as const }
        : {}),
      ...(launchArgs.launchPlatform ? { launchPlatform: launchArgs.launchPlatform } : {}),
      ...(startupPlan ? { startupPlan } : {}),
      ...(draftLaunchedNatively ? { draftLaunchedNatively: true } : {}),
      ...(args.isEnvironmentTarget ? { isEnvironmentTarget: true } : {})
    }
  })
  if (!dispatched.ok) {
    launchArgs.onFailureNotified?.()
    return false
  }
  return true
}
