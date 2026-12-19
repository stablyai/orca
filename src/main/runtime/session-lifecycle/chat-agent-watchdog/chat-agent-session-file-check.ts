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

/** Every named history file is there; a resume of a session whose file is gone would fail after the stop. */
export async function sessionFilesPresent(
  paths: readonly (string | undefined)[]
): Promise<boolean> {
  const named = [...new Set(paths.filter((path): path is string => !!path))]
  const present = await Promise.all(
    named.map((path) =>
      access(path).then(
        () => true,
        () => false
      )
    )
  )
  return present.every(Boolean)
}
