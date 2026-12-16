import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { launchAgentTabShortcut } from '@/components/terminal/keyboard-shortcuts/agent-tab-shortcut-launch'
import { resolveTerminalAgentTabShortcut } from '@/components/terminal/keyboard-shortcuts/terminal-agent-tab-shortcut'
import { getDetectionTargetIdentityForWorktree } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { reportAgentWorkspaceActivation } from '@/lib/workspace/activation/worktree-activation-outcome'
import { agentPromptRidesLaunchCommand } from '../../../../shared/agent-launch/startup/tui-agent-startup'
import { buildTaskStartPrompt, type TaskStartSource } from './task-start-prompt'

/** Starting in chat needs a selected workspace to open the chat in; there is no fallback target. */
export function useCanStartTaskChat(): boolean {
  return useAppStoreKey('activeWorktreeId', (activeWorktreeId) => activeWorktreeId !== null)
}

/** Opens a new chat with the default agent in the selected workspace, exactly as New Agent would, and sends the task as its first message. */
export function startTaskInChat(source: TaskStartSource): void {
  const state = useAppStore.getState()
  const worktreeId = state.activeWorktreeId
  if (!worktreeId) {
    return
  }
  state.recordFeatureInteraction(`${source.provider}-tasks` as const)
  const executionHostId = state.activeWorkspaceExecutionHostId ?? undefined
  const detectionTarget = getDetectionTargetIdentityForWorktree(state, worktreeId)
  const shortcut = resolveTerminalAgentTabShortcut({
    activeWorktreeId: worktreeId,
    keybindings: state.keybindings,
    matchShortcut: (actionId) => actionId === 'tab.newAgent'
  })
  launchAgentTabShortcut(
    worktreeId,
    shortcut,
    () => {
      const latest = useAppStore.getState()
      return (
        latest.activeWorktreeId === worktreeId &&
        getDetectionTargetIdentityForWorktree(latest, worktreeId) === detectionTarget
      )
    },
    (agent) => ({
      prompt: buildTaskStartPrompt(source),
      // Why: an agent that reads its prompt after start would otherwise get the task as an unsent draft.
      ...(agentPromptRidesLaunchCommand(agent)
        ? {}
        : { promptDelivery: 'submit-after-ready' as const }),
      launchSource: 'task_page',
      // Why: the Tasks page covers the workspace, so the view moves there before the chat tab opens.
      beforeSurfaceOpen: () =>
        reportAgentWorkspaceActivation(
          activateAndRevealWorkspaceWithOutcome(worktreeId, {
            providesInitialSurface: true,
            navigationIntent: 'user-open',
            ...(executionHostId ? { executionHostId } : {})
          }),
          null
        )
    })
  )
}
