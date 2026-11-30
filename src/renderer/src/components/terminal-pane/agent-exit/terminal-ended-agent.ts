import { useAppStore } from '@/store/index'
import { getLastPaneAgent } from '@/lib/agent-session/resume/pane-agent-restart'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

/** The agent a terminal was running when the terminal itself ended, so its pane can offer it back. */
export type TerminalEndedAgent = { paneKey: string; agent: TuiAgent; sessionId: string | null }

/** Read before the exit retires the pane's agent state: an agent still in the foreground, or mid-turn, means the
 *  terminal ended under it (killed, out of memory), since agents run inside the pane's shell. */
export function readTerminalEndedAgent(paneKey: string): TerminalEndedAgent | null {
  const state = useAppStore.getState()
  if (state.settings?.terminalAgentExitResumePrompt === false) {
    return null
  }
  const foreground = state.paneForegroundAgentByPaneKey[paneKey]
  const agentInForeground =
    foreground?.agent != null &&
    !foreground.shellForeground &&
    foreground.agentEvidence === 'process-read'
  const working = state.agentStatusByPaneKey.get(paneKey)?.state === 'working'
  if (!agentInForeground && !working) {
    return null
  }
  const last = getLastPaneAgent(state, paneKey)
  return last ? { paneKey, ...last } : null
}
