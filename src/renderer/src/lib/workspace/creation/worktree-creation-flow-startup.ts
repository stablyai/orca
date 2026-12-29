import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { useAppStore } from '@/store/index'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { runtimeTargetForRepoOwner } from '@/lib/workspace/ownership/repo-runtime-owner'
import type { WorktreeStartupPayload } from '@/lib/workspace/creation/worktree-startup-payload'
import type {
  WorktreeCreationPhase,
  WorktreeCreationRequest
} from '@/lib/workspace/creation/pending-worktree-creation'

// Match composer startup options; seed in renderer only when backend did not launch a terminal.
export function buildWorktreeCreationStartupOpt(
  request: WorktreeCreationRequest,
  backendSpawned: boolean
): WorktreeStartupPayload | undefined {
  if (!request.agent && request.startup && !backendSpawned) {
    // A plain terminal's first command, when the host started none.
    return { command: request.startup.command }
  }
  const plan = request.startupPlan
  if ((!plan && !request.creationStartup) || !request.agent || backendSpawned) {
    return undefined
  }
  const intent = request.creationStartup
  const freshAgentLaunch = !request.ephemeralVmRecipe
    ? {
        ...request.launchInputs,
        prompt: request.launchDraftPrompt ?? request.quickPrompt,
        promptDelivery: request.launchDraftPrompt ? ('draft' as const) : ('auto-submit' as const),
        recovery: true as const,
        legacy: () =>
          intent?.legacy().promptPlan ?? {
            startupPlan: plan ?? null,
            pasteDraftAfterLaunch: plan?.draftPrompt ?? plan?.followupPrompt ?? null,
            submitPastedPrompt: Boolean(plan?.followupPrompt)
          }
      }
    : undefined
  const launchToken = intent ? (intent.launchToken ??= createBrowserUuid()) : plan?.launchToken
  return {
    command: plan?.launchCommand ?? '',
    ...(freshAgentLaunch ? { freshAgentLaunch } : {}),
    ...(plan?.env ? { env: plan?.env } : {}),
    launchConfig: plan?.launchConfig,
    ...(launchToken ? { launchToken } : {}),
    ...(request.agent ? { launchAgent: request.agent } : {}),
    ...(plan?.draftPrompt ? { draftPrompt: plan?.draftPrompt } : {}),
    // This view-only marker identifies unsent TUI context even for argv-prefill plans without draftPrompt.
    ...(plan?.startupCommandDelivery
      ? { startupCommandDelivery: plan?.startupCommandDelivery }
      : {}),
    // Command Code needs prompt status before its first hook; carry it through startup.
    ...(request.agent === 'command-code' && request.quickPrompt.trim().length > 0
      ? { initialAgentStatus: { agent: request.agent, prompt: request.quickPrompt.trim() } }
      : {}),
    ...(request.quickTelemetry ? { telemetry: request.quickTelemetry } : {})
  }
}

export function getWorktreeCreationIndeterminate(request: WorktreeCreationRequest): boolean {
  if (request.worktreeCreateProgressMode) {
    return request.worktreeCreateProgressMode === 'indeterminate'
  }
  // Why: progress follows the host the workspace is created on, not the focused one.
  const target = request.executionHostId
    ? ipcOrRuntimeTargetForHostId(request.executionHostId)
    : runtimeTargetForRepoOwner(useAppStore.getState(), request.repoId)
  return target?.kind !== 'local'
}

export function getInitialWorktreeCreationPhase(
  request: WorktreeCreationRequest
): WorktreeCreationPhase {
  if (request.hookPreparation) {
    return 'preparing'
  }
  if (request.newContainer) {
    return 'starting-container'
  }
  return request.ephemeralVmRecipe && !request.ephemeralVmRuntimeId ? 'provisioning-vm' : 'fetching'
}
