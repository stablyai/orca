import { useAppStore } from '@/store/index'
import { getLastPaneAgent } from '@/lib/agent-session/resume/pane-agent-restart'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'

/** The agent a terminal was running when the terminal itself ended, so its pane can offer it back. */
export type TerminalEndedAgent = { paneKey: string; agent: TuiAgent; sessionId: string | null }

/** Read before the exit retires the pane's agent state. Agents run inside the pane's shell, so a terminal that
 *  exited with a failing code while its agent was mid-turn or still in the foreground ended under that agent. */
export function readTerminalEndedAgent(
  paneKey: string,
  exitCode: number
): TerminalEndedAgent | null {
  const state = useAppStore.getState()
  if (state.settings?.terminalAgentExitResumePrompt === false) {
    return null
  }
  const foreground = state.paneForegroundAgentByPaneKey[paneKey]
  const foregroundAgent =
    foreground?.agent && !foreground.shellForeground && foreground.agentEvidence === 'process-read'
      ? foreground.agent
      : null
  // A process-detected agent without hooks has no status row: it can start fresh, with no session to resume.
  const hookless =
    foregroundAgent && isTuiAgent(foregroundAgent)
      ? { agent: foregroundAgent, sessionId: null }
      : null
  const remembered = getLastPaneAgent(state, paneKey)
  // The remembered agent outlives its exit, so a different agent in the foreground now is the one that ended.
  const last =
    hookless && remembered?.agent !== hookless.agent ? hookless : (remembered ?? hookless)
  if (!last) {
    return null
  }
  const entry = state.agentStatusByPaneKey.get(paneKey)
  const working = entry?.state === 'working' && entry.agentType === last.agent
  const agentInForeground = foregroundAgent === last.agent
  // Code 0 is also what a confirmed stop (terminal.stop, a closed pane) reports, so only a failing exit counts.
  return exitCode !== 0 && (working || agentInForeground) ? { paneKey, ...last } : null
}
