import { useAppStore } from '../../../store/index'
import { subscribeAppStoreKeys } from '../../../store/use-app-store-keys'
import {
  rememberRunningPaneAgents,
  restartPaneAgent
} from '@/lib/agent-session/resume/pane-agent-restart'
import type { PaneAgentRestartResult } from '../../../../../shared/native-chat/agent-presence/pane-agent-restart-contract'

/** Answers a paired client's request to restart a pane's agent, and remembers what each agent ran with. */
export function registerPaneAgentRestartIpcBridge(unsubs: (() => void)[]): void {
  let previous = useAppStore.getState().agentStatusByPaneKey
  unsubs.push(
    subscribeAppStoreKeys(['agentStatusByPaneKey'], () => {
      const state = useAppStore.getState()
      if (state.agentStatusByPaneKey !== previous) {
        const before = previous
        previous = state.agentStatusByPaneKey
        rememberRunningPaneAgents(state, before)
      }
    })
  )
  const { onRequestPaneAgentRestart, replyPaneAgentRestart } = window.api.ui
  if (!onRequestPaneAgentRestart || !replyPaneAgentRestart) {
    return
  }
  unsubs.push(
    onRequestPaneAgentRestart(({ requestId, ...request }) => {
      // Why: main holds the caller's RPC open until this reply, so a throw must still answer.
      const failed: PaneAgentRestartResult = { ok: false, reason: 'failed' }
      void restartPaneAgent(request)
        .catch(() => failed)
        .then((result) => replyPaneAgentRestart({ requestId, result }))
    })
  )
}
