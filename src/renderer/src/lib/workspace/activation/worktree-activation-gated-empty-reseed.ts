import {
  gateWorktreeAgentActivation,
  type WorktreeAgentActivationOutcome
} from './worktree-agent-activation-gate'
import {
  reseedGatedEmptyWorkspace,
  type GatedEmptyWorkspaceReseedIntent
} from './initial-surface/worktree-initial-terminal-seeding'
import { resumeSleepingAgentSessionsForWorktree } from '@/lib/agent-session/resume/resume-sleeping-agent-session'
import { shouldAutoCreateInitialTerminal } from './initial-surface/initial-terminal'
import {
  canInspectAgentActivationInventory,
  workspaceHasSleepingAgentSessions
} from './worktree-agent-activation-gate'
import type { AppState } from '@/store/types'
import {
  emptyWorkspaceDefaultChatAwaitsDetection,
  loadEmptyWorkspaceDefaultChatDetection
} from './initial-surface/empty-workspace-default-agent-chat'
import {
  claimEmptyWorkspaceDefaultSurface,
  isEmptyWorkspaceDefaultSurfacePending,
  releaseEmptyWorkspaceDefaultSurface
} from './initial-surface/empty-workspace-default-surface-claims'

const latestReseedIntentByGate = new WeakMap<
  Promise<WorktreeAgentActivationOutcome>,
  GatedEmptyWorkspaceReseedIntent
>()

export function shouldGateWorkspaceAgents(
  state: Pick<AppState, 'sleepingAgentSessionsByPaneKey' | 'reconcileWorktreeTabModel'>,
  workspaceKey: string,
  hasActivationWork: boolean
): boolean {
  return (
    !hasActivationWork &&
    (workspaceHasSleepingAgentSessions(state, workspaceKey) ||
      (canInspectAgentActivationInventory() &&
        shouldAutoCreateInitialTerminal(
          state.reconcileWorktreeTabModel(workspaceKey).renderableTabCount
        )))
  )
}

export function resumeOrGateWorkspaceAgents(
  workspaceKey: string,
  shouldGate: boolean,
  focusExistingTabOnly: boolean | undefined,
  intent: GatedEmptyWorkspaceReseedIntent
): void {
  if (focusExistingTabOnly) {
    return
  }
  if (shouldGate) {
    gateAndReseedEmptyWorkspace(workspaceKey, intent)
  } else {
    resumeSleepingAgentSessionsForWorktree(workspaceKey)
  }
}

export function gateAndReseedEmptyWorkspace(
  workspaceKey: string,
  intent: GatedEmptyWorkspaceReseedIntent
): void {
  const gate = gateWorktreeAgentActivation(workspaceKey)
  latestReseedIntentByGate.set(gate, intent)
  void gate.then((outcome) => {
    if (latestReseedIntentByGate.get(gate) !== intent) {
      return
    }
    latestReseedIntentByGate.delete(gate)
    if (outcome !== 'empty') {
      return
    }
    const awaitsDetection =
      intent.seedUserDefaultSurface && emptyWorkspaceDefaultChatAwaitsDetection(workspaceKey)
    if (!awaitsDetection && !isEmptyWorkspaceDefaultSurfacePending(workspaceKey)) {
      reseedGatedEmptyWorkspace(workspaceKey, intent)
      return
    }
    // Why: the default agent depends on the host's list; seeding before it loads locks in a shell.
    // A wait already pending takes this later intent instead, so the latest activation wins.
    if (!claimEmptyWorkspaceDefaultSurface(workspaceKey, intent)) {
      return
    }
    const settle = (): void => {
      const latestIntent = releaseEmptyWorkspaceDefaultSurface(workspaceKey)
      // Re-checks the active workspace, host, and emptiness the wait may have changed.
      if (latestIntent) {
        reseedGatedEmptyWorkspace(workspaceKey, latestIntent)
      }
    }
    void loadEmptyWorkspaceDefaultChatDetection(workspaceKey).then(settle, settle)
  })
}
