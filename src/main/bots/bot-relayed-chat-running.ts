import {
  chatTurnRunning,
  type ChatStateReader
} from '../native-chat/agent-session-wire/observations/chat-turn-running'
import { botModelRelayTookTurnOver } from './bot-model-relay-registry'

/** Whether a chat's lead turn runs, or its failed turn is being carried on by another model: that
 *  chat has stopped only between the two turns. Null when the chat isn't loaded here. */
export async function relayedChatRunning(
  readChat: ChatStateReader,
  sessionId: string
): Promise<boolean | null> {
  const state = await readChat(sessionId)
  if (!state) {
    return null
  }
  const request = state.latestRequest
  if (chatTurnRunning(state) || request?.outcome !== 'failure') {
    return chatTurnRunning(state)
  }
  if (!(await botModelRelayTookTurnOver(sessionId, [request.id]))) {
    return false
  }
  // The other model's turn may have started, or even ended, while the relay decided.
  const now = await readChat(sessionId)
  if (now === null) {
    return null
  }
  return now.latestRequest?.id === request.id || chatTurnRunning(now)
}
