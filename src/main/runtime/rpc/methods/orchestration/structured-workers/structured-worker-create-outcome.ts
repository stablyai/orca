import { isDefinitiveAgentSessionCreateRefusal } from '../../../../../../shared/agent-session/failures/agent-session-definitive-refusal'
import type { createStructuredAgentSessionForWorktree } from '../../structured-sessions/creation/structured-agent-session-create'

/** Only definitive refusal proves no session exists. Unknown/throws after attach may leave a live child and tab, so attempt cleanup. */
export function structuredCreateMayHaveCommitted(
  created: Awaited<ReturnType<typeof createStructuredAgentSessionForWorktree>> | undefined
): boolean {
  return !created || created.ok || !isDefinitiveAgentSessionCreateRefusal(created.refusal.code)
}
