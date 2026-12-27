import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type { projectSelectedSourceControlActionLaunch } from '#shared/source-control/ai/recipes/source-control-action-launch-preferences'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import type { AppState } from '@/store/types'
import type { RunSourceControlAgentActionStartArgs } from './source-control-agent-action-start-args'

type ActionLaunchProjection = ReturnType<typeof projectSelectedSourceControlActionLaunch>

/** `stopped`: cancelled, or refused with its own notice. */
type LaunchOutcome = LaunchResult | 'stopped'

type LaunchResult = { launched: boolean; failureNotified: boolean }

/** Hands the launch to the surface that opened the composer. */
export async function launchThroughCaller(
  args: RunSourceControlAgentActionStartArgs,
  onStart: NonNullable<RunSourceControlAgentActionStartArgs['onStart']>,
  projection: ActionLaunchProjection
): Promise<LaunchOutcome> {
  const {
    commandInput: _prompt,
    agentArgs,
    actionAgentArgs,
    requestedSurface: _requestedSurface,
    selectedExecutionHostId: _selectedExecutionHostId,
    ...launchOptions
  } = projection
  let failureNotified = false
  const launched = await onStart({
    signal: args.signal,
    onCreateAccepted: args.onCreateAccepted,
    onFailureNotified: () => {
      failureNotified = true
    },
    agentLaunchPreferences: args.agentLaunchPreferences,
    agent: args.selectedAgent,
    commandInput: args.trimmedCommandInput,
    agentArgs,
    ...(actionAgentArgs !== undefined ? { actionAgentArgs } : {}),
    ...launchOptions,
    ...(args.launchChoice ? { launchChoice: args.launchChoice } : {})
  })
  if (launched === 'cancelled') {
    return 'stopped'
  }
  if (launched) {
    args.onLaunchAccepted?.()
  }
  return { launched, failureNotified }
}

/** Opens the agent here, or in the background when it belongs to another workspace than the one shown. */
export async function launchInNewTab(
  args: RunSourceControlAgentActionStartArgs,
  projection: ActionLaunchProjection,
  destination: {
    worktreeId: string
    inPlaceWorkspaceId: string | undefined
    activeGroupIds: AppState['activeGroupIdByWorktree']
  }
): Promise<LaunchOutcome> {
  const { initialCwd, placementWorkspaceId } = args
  const { worktreeId, inPlaceWorkspaceId, activeGroupIds } = destination
  const {
    commandInput: _prompt,
    agentArgs,
    actionAgentArgs,
    requestedSurface,
    selectedExecutionHostId,
    ...launchOptions
  } = projection
  const inBackground = Boolean(placementWorkspaceId) && !inPlaceWorkspaceId
  const result = launchAgentInNewTabWithOutcome({
    requestId: createNonSecureContextUuid(),
    ...(inBackground ? { activate: false } : {}),
    agent: args.selectedAgent,
    worktreeId: inPlaceWorkspaceId ?? worktreeId,
    ...(inPlaceWorkspaceId && inPlaceWorkspaceId !== worktreeId
      ? { trustWorktreeId: worktreeId }
      : {}),
    groupId: inBackground
      ? (activeGroupIds[worktreeId] ?? worktreeId)
      : ((inPlaceWorkspaceId ? activeGroupIds[inPlaceWorkspaceId] : undefined) ??
        args.groupId ??
        placementWorkspaceId ??
        worktreeId),
    ...(!inBackground && initialCwd ? { initialCwd } : {}),
    prompt: args.trimmedCommandInput,
    agentArgs,
    ...launchOptions,
    requestedSurface,
    ...(actionAgentArgs !== undefined ? { actionAgentArgs } : {}),
    selectedExecutionHostId,
    promptDelivery: args.promptDelivery,
    launchPlatform: args.launchPlatform,
    launchSource: args.launchSource
  })
  if (!result || 'refused' in result) {
    return 'stopped'
  }
  if (result.surface.kind === 'local-terminal' && !inBackground) {
    focusTerminalTabSurface(result.surface.tabId)
  }
  // Park launch state before slow submit-after-ready completes; host writes still wait for delivery.
  args.onLaunchAccepted?.()
  const outcome = result.promptDeliveryResult
    ? await readPromptDelivery(result.promptDeliveryResult)
    : { launched: true, failureNotified: false }
  if (!outcome.launched) {
    args.onLaunchAborted?.()
  }
  return outcome
}

async function readPromptDelivery(
  delivery: Promise<{ delivered: boolean; failureNotified: boolean }>
): Promise<LaunchResult> {
  try {
    const { delivered, failureNotified } = await delivery
    return { launched: delivered, failureNotified }
  } catch (error) {
    console.error('promptDeliveryResult rejected', error)
    return { launched: false, failureNotified: false }
  }
}
