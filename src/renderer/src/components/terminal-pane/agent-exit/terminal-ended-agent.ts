import { useAppStore } from '@/store/index'
import { getLastPaneAgent } from '@/lib/agent-session/resume/pane-agent-restart'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

/** The agent a terminal was running when the terminal itself ended, so its pane can offer it back. */
export type TerminalEndedAgent = { paneKey: string; agent: TuiAgent; sessionId: string | null }

/** Read before the exit retires the pane's agent state. Agents run inside the pane's shell, so the terminal ended
 *  under one when it was mid-turn, or still in the foreground and the terminal did not exit cleanly; a clean exit
 *  with only the cached foreground can be the shell quitting just after the agent did, before that was published. */
export function readTerminalEndedAgent(
  paneKey: string,
  exitCode: number
): TerminalEndedAgent | null {
  const state = useAppStore.getState()
  if (state.settings?.terminalAgentExitResumePrompt === false) {
    return null
  }
  const last = getLastPaneAgent(state, paneKey)
  if (!last) {
    return null
  }
  const entry = state.agentStatusByPaneKey.get(paneKey)
  const working = entry?.state === 'working' && entry.agentType === last.agent
  const foreground = state.paneForegroundAgentByPaneKey[paneKey]
  const agentInForeground =
    foreground?.agent === last.agent &&
    !foreground.shellForeground &&
    foreground.agentEvidence === 'process-read'
  return working || (agentInForeground && exitCode !== 0) ? { paneKey, ...last } : null
}
