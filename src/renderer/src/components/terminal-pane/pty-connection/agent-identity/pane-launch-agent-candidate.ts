import {
  agentSuppressesOscColorQueryReplies,
  isTuiAgent
} from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { recognizeAgentLaunchCommand } from '../../../../../../shared/agent-launch/startup/agent-command-line-intent'
import { COMMAND_TOKEN_SCAN_MAX_CHARS } from '../../../../../../shared/shell/command-resolution/command-token-scanner'

/** The store slice the launch-agent ladder reads. */
export type PaneLaunchAgentStoreSlice = {
  tabsByWorktree: Record<string, { id: string; launchAgent?: string }[] | undefined>
  agentLaunchConfigByPaneKey: Record<string, { identity?: { agentType?: string } } | undefined>
}

export type PaneLaunchAgentPaneSlice = {
  worktreeId: string
  tabId: string
  paneKey: string
  startup?: {
    command?: string
    launchAgent?: string
    initialAgentStatus?: { agent?: string }
  } | null
}

/** Share expected-agent precedence across finish confirmation and visible sampling; launch config may precede its identity. */
export function resolvePaneLaunchAgentCandidate(
  state: PaneLaunchAgentStoreSlice,
  pane: PaneLaunchAgentPaneSlice
): string | undefined {
  const registered = state.agentLaunchConfigByPaneKey[pane.paneKey]?.identity?.agentType
  const command = pane.startup?.command
  return (
    state.tabsByWorktree[pane.worktreeId]?.find((tab) => tab.id === pane.tabId)?.launchAgent ??
    pane.startup?.launchAgent ??
    pane.startup?.initialAgentStatus?.agent ??
    (isTuiAgent(registered) ? registered : undefined) ??
    (command && command.length <= COMMAND_TOKEN_SCAN_MAX_CHARS
      ? recognizeAgentLaunchCommand(command)?.agent
      : undefined)
  )
}

/** The same ladder, narrowed to a recognized TUI agent. */
export function resolvePaneLaunchTuiAgent(
  state: PaneLaunchAgentStoreSlice,
  pane: PaneLaunchAgentPaneSlice
): TuiAgent | null {
  const candidate = resolvePaneLaunchAgentCandidate(state, pane)
  return isTuiAgent(candidate) ? candidate : null
}

// Prefer this pane's own launch evidence over the tab's agent, which can name a different split (#51192).
export function paneShouldAnswerOscColorQueries(
  state: PaneLaunchAgentStoreSlice,
  pane: PaneLaunchAgentPaneSlice
): boolean {
  const command = pane.startup?.command
  const agent =
    [
      pane.startup?.launchAgent,
      pane.startup?.initialAgentStatus?.agent,
      state.agentLaunchConfigByPaneKey[pane.paneKey]?.identity?.agentType
    ].find(isTuiAgent) ??
    (command && command.length <= COMMAND_TOKEN_SCAN_MAX_CHARS
      ? recognizeAgentLaunchCommand(command)?.agent
      : undefined) ??
    state.tabsByWorktree[pane.worktreeId]?.find((tab) => tab.id === pane.tabId)?.launchAgent
  return !agentSuppressesOscColorQueryReplies(agent)
}
