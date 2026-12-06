import { access } from 'node:fs/promises'
import type { ChatAgentWatchdogState } from '../../../../shared/native-chat/agent-presence/chat-agent-watchdog-policy'

/** A stopped agent's session whose history file is gone cannot be resumed: say so rather than fail on click. */
export async function withSessionFileCheck(
  state: ChatAgentWatchdogState
): Promise<ChatAgentWatchdogState> {
  const { transcriptPath } = state
  if (state.phase === 'running' || !transcriptPath) {
    return state
  }
  const present = await access(transcriptPath).then(
    () => true,
    () => false
  )
  return present ? state : { ...state, sessionFileMissing: true }
}
