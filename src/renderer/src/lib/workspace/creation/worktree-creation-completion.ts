import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { useAppStore } from '@/store/index'
import { ensureAgentStartupInTerminal } from '@/lib/workspace/creation/new-workspace'
import { queueWorkspaceActivationTerminalFocus } from '@/lib/workspace/activation/workspace-activation-terminal-focus'
import { seedAgentTabStateAfterWorktreeCreate } from '@/lib/workspace/creation/worktree-creation-agent-seeds'
import type { ActivateAndRevealResult } from '@/lib/workspace/activation/worktree-activation-outcome'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'

export async function completeWorktreeCreation(args: {
  creationId: string
  request: WorktreeCreationRequest
  worktreeId: string
  structuredLaunchAccepted: boolean
  activation: ActivateAndRevealResult | false
  primaryTabId: string | null
  startupTerminalTabId?: string
  startupAgent?: TuiAgent
  backendSpawned: boolean
  /** The host was asked to plan the agent launch, so the desktop's plan never runs. */
  hostPlannedStartup: boolean
  focusOnCompletion: boolean
  ownedElsewhere?: boolean
  /** Nothing took the task, so what was typed stays to send again. */
  keepsStartPageDraft?: boolean
  skipRemovePending?: boolean
}): Promise<void> {
  const { request } = args
  const creationHostId = request.workspaceRunContext?.hostId ?? request.executionHostId
  let delivery: Promise<boolean> | undefined
  if (!args.ownedElsewhere) {
    // Why: an agent the host planned but did not start has no tab to seed and is not the window's to start.
    const hostAgentMissing = args.hostPlannedStartup && !args.backendSpawned
    if (hostAgentMissing && !args.structuredLaunchAccepted) {
      delivery = Promise.resolve(false)
    }
    if (!args.structuredLaunchAccepted && !hostAgentMissing) {
      seedAgentTabStateAfterWorktreeCreate({
        request,
        worktreeId: args.worktreeId,
        primaryTabId: args.primaryTabId,
        startupTerminalTabId: args.startupTerminalTabId,
        startupAgent: args.startupAgent,
        backendSpawned: args.backendSpawned
      })
    }
    const paired =
      parseExecutionHostId(creationHostId)?.kind === 'runtime' ||
      Boolean(runtimeEnvironmentIdOrLocalUnlessTwin(useAppStore.getState(), args.worktreeId))
    const deferred =
      !args.structuredLaunchAccepted &&
      !args.backendSpawned &&
      !args.hostPlannedStartup &&
      (!paired || request.ephemeralVmRecipe)
        ? (request.startupPlan ?? request.creationStartup?.legacy().startupPlan)
        : null
    if (deferred) {
      delivery = ensureAgentStartupInTerminal({
        worktreeId: args.worktreeId,
        primaryTabId: args.primaryTabId,
        startup: deferred
      }).catch(() => false)
    }
    if (
      !args.structuredLaunchAccepted &&
      !request.suppressTerminalFocusOnCompletion &&
      args.focusOnCompletion
    ) {
      queueWorkspaceActivationTerminalFocus(args.worktreeId, args.activation)
    }
  }

  const draft = request.startPageDraft
  if (draft && !args.keepsStartPageDraft) {
    useAppStore.getState().finishStartPageDraft(draft, delivery)
  }
  if (!args.skipRemovePending) {
    // Why: clearing synchronously after activation lets React commit the panel-to-terminal swap in one frame.
    useAppStore.getState().removePendingWorktreeCreation(args.creationId, { cleanupVm: false })
  }

  // Why: note persistence is cosmetic and should not delay the visible workspace handoff.
  if (request.note) {
    try {
      const store = useAppStore.getState()
      // Why: an SSH workspace behind a paired server keeps its SSH host, not the requested server's.
      const executionHostId =
        store.getKnownWorktreeById(args.worktreeId, creationHostId)?.hostId ?? creationHostId
      await store.updateWorktreeMeta(
        args.worktreeId,
        { comment: request.note },
        { executionHostId }
      )
    } catch {
      console.error('Failed to update worktree meta after creation')
    }
  }
}
