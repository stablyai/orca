import type { AgentSessionTurnRetryActivity } from '../../../shared/agent-session/agent-session-wire'
import { formatNativeChatRetryLabel } from '../../../shared/native-chat/transcript/turns/native-chat-retry-status'
import type { AcpPromptRequestObserver } from '../protocol/acp-prompt-request'
import type { AcpStructuredTurnsDeps } from './acp-turn-dispatch-contract'

/** Shows a prompt held by a busy refusal as a live retry on its own open turn. */
export function createAcpBusyWaitObserver(
  deps: Pick<AcpStructuredTurnsDeps, 'lane' | 'now'>,
  isActive: () => boolean,
  promptId: string
): AcpPromptRequestObserver {
  return {
    onBusyWait: ({ error, delayMs }) => {
      if (!isActive()) {
        return
      }
      const rawMessage = error.message.trim()
      const retry: AgentSessionTurnRetryActivity = {
        kind: 'server_error',
        retryAt: Math.round(deps.now() + delayMs),
        ...(rawMessage ? { rawMessage } : {})
      }
      deps.lane.apply([
        { type: 'activity', turn: promptId, text: formatNativeChatRetryLabel(retry), retry }
      ])
    },
    onBusyClear: () => {
      if (isActive()) {
        deps.lane.apply([{ type: 'activity', turn: promptId, text: null }])
      }
    }
  }
}
