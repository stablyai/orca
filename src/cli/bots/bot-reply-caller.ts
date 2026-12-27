import { readCallerPaneKey } from '../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { throwUnansweredPaneCheck } from '../runtime/claude-background-caller'
import { RuntimeClientError } from '../runtime/connection/types'

export type ReplyCaller = { paneKey: string } | { sessionId: string }

export function replyCaller(): ReplyCaller {
  const paneKey = readCallerPaneKey(process.env)
  // A native chat's agent has no pane; its session id names the chat.
  const sessionId = readInjectedAgentSessionId()
  if (paneKey) {
    return { paneKey }
  }
  if (sessionId) {
    return { sessionId }
  }
  throwUnansweredPaneCheck()
  throw new RuntimeClientError(
    'invalid_argument',
    'Run this from an agent a Slack, GitHub or Linear message woke; this is not an Orca agent pane or chat.'
  )
}
