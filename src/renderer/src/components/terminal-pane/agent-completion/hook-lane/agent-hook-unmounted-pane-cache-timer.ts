import { useAppStore } from '@/store'
import { resolveTerminalPromptCacheTimerFromAgentStatus } from '@/store/terminals/prompt-cache-timer'
import type { AgentCompletionStatusSnapshot } from '../agent-completion-coordinator-types'

// Why: a pane no window mounted (a remote pane never opened here) has no titles to watch, so its accepted hooks drive the timer.
export function applyUnmountedPaneCacheTimer(
  paneKey: string,
  _payload: AgentCompletionStatusSnapshot
): void {
  const state = useAppStore.getState()
  const next = resolveTerminalPromptCacheTimerFromAgentStatus({
    paneKey,
    entry: state.agentStatusByPaneKey.get(paneKey),
    current: state.cacheTimerByKey[paneKey]
  })
  if (next !== 'unchanged') {
    state.setCacheTimerStartedAt(paneKey, next)
  }
}
