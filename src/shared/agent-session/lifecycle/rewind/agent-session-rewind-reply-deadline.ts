import type { AgentSessionRewindSendOutcome } from './agent-session-rewind-request'

/** Past every transport's own rewind deadline: a reply that never comes is an unknown outcome, not a held chat. */
export const AGENT_SESSION_REWIND_REPLY_TIMEOUT_MS = 200_000

/** The reply, or an unknown outcome once the deadline passes; a later reply is dropped. */
export function withinAgentSessionRewindReplyDeadline(
  sent: Promise<AgentSessionRewindSendOutcome>
): Promise<AgentSessionRewindSendOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<AgentSessionRewindSendOutcome>((resolve) => {
    timer = setTimeout(
      () => resolve({ kind: 'not-done', failure: { kind: 'unconfirmed' } }),
      AGENT_SESSION_REWIND_REPLY_TIMEOUT_MS
    )
  })
  return Promise.race([sent, expired]).finally(() => clearTimeout(timer))
}
