import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { tuiAgentToAgentKind } from '#shared/agent-status/identity/agent-kind'
import {
  withPendingChatInput,
  type PendingWorktreeCreation,
  type WorktreeCreationRequest
} from './pending-worktree-creation'

/** Project the final structured launch request from the frozen pending creation entry. */
export function projectPendingStructuredWorktreeRequest(
  pending: PendingWorktreeCreation | undefined,
  request: WorktreeCreationRequest
): WorktreeCreationRequest {
  const pick = pending?.chatLaunchPick
  if (!pick) {
    const mergedChatSessionOptions =
      request.launchInputs?.chatSessionOptions || pending?.request.launchInputs?.chatSessionOptions
        ? {
            ...request.launchInputs?.chatSessionOptions,
            ...pending?.request.launchInputs?.chatSessionOptions
          }
        : undefined
    const mergedLaunchInputs = pending?.request.launchInputs
      ? {
          ...request.launchInputs,
          ...pending.request.launchInputs,
          ...(mergedChatSessionOptions ? { chatSessionOptions: mergedChatSessionOptions } : {})
        }
      : request.launchInputs
    return withPendingChatInput(pending, {
      ...request,
      ...(mergedLaunchInputs ? { launchInputs: mergedLaunchInputs } : {})
    })
  }
  const targetOptions = pick.options ? { ...pick.options } : {}
  const hasTargetOptions = Object.keys(targetOptions).length > 0
  const targetLegacyInputs = hasTargetOptions ? { sessionOptions: targetOptions } : undefined
  // A custom agent has no terminal startup, so the first agent's must not be rebuilt for it.
  const originalStartup = isTuiAgent(pick.agent) ? request.creationStartup : undefined
  const originalLegacy = originalStartup?.legacy
  const targetLegacy:
    | NonNullable<WorktreeCreationRequest['creationStartup']>['legacy']
    | undefined = originalLegacy
    ? (text, delivery, overrides) =>
        originalLegacy(text, delivery, {
          agent: pick.agent,
          launchInputs: targetLegacyInputs,
          ...overrides
        })
    : undefined
  const wasEager = request.startupPlan !== null || request.startup !== undefined
  const rebuilt = wasEager && targetLegacy ? targetLegacy() : null
  const creationStartup = originalStartup
    ? (() => {
        const { sessionOptions: _stale, ...rest } = originalStartup
        return {
          ...rest,
          ...(hasTargetOptions ? { sessionOptions: targetOptions } : {}),
          legacy: targetLegacy!
        }
      })()
    : undefined
  const quickTelemetry = request.quickTelemetry
    ? { ...request.quickTelemetry, agent_kind: tuiAgentToAgentKind(pick.agent) }
    : null
  return withPendingChatInput(pending, {
    ...request,
    agent: pick.agent,
    requestedSurface: undefined,
    launchInputs: { chatSessionOptions: targetOptions, ...targetLegacyInputs },
    legacyLaunchInputs: undefined,
    startupPlan: rebuilt?.startupPlan ?? null,
    startup: rebuilt?.backendStartup,
    creationStartup,
    quickTelemetry
  })
}
