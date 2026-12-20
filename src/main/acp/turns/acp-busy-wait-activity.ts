import type { AgentSessionTurnRetryActivity } from '../../../shared/agent-session/agent-session-wire'
import { formatNativeChatRetryLabel } from '../../../shared/native-chat/transcript/turns/native-chat-retry-status'
import type { AcpPromptBusyWait, AcpPromptRequestObserver } from '../protocol/acp-prompt-request'
import type { AcpInFlightTurn } from './acp-structured-turn-settlement'
import type { AcpTurnFlightContext } from './acp-turn-flight-context'

type AcpBusyWaitContext = {
  deps: Pick<AcpTurnFlightContext['deps'], 'lane' | 'now'>
  isEnded: () => boolean
}

export function createAcpBusyWaitObserver(
  ctx: AcpBusyWaitContext,
  isActive: (entry: AcpInFlightTurn) => boolean,
  entry: AcpInFlightTurn,
  promptId: string
): AcpPromptRequestObserver {
  return {
    onBusyWait: (wait: AcpPromptBusyWait) => {
      if (!isActive(entry) || ctx.isEnded()) {
        return
      }
      entry.busyWaiting = true
      const rawMessage = wait.error.message.trim() || undefined
      const retry: AgentSessionTurnRetryActivity = {
        kind: 'agent_busy',
        retryAt: Math.round(ctx.deps.now() + wait.delayMs),
        ...(rawMessage ? { rawMessage } : {})
      }
      ctx.deps.lane.apply([
        { type: 'activity', turn: promptId, text: formatNativeChatRetryLabel(retry), retry }
      ])
    },
    onBusyClear: () => {
      if (!entry.busyWaiting) {
        return
      }
      entry.busyWaiting = false
      if (!isActive(entry) || ctx.isEnded()) {
        return
      }
      ctx.deps.lane.apply([{ type: 'activity', turn: promptId, text: null }])
    }
  }
}
