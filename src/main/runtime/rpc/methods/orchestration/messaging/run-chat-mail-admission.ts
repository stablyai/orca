import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import {
  admitRunChatCloseSource,
  hasRunChatClosePublication
} from '../../../../agent-session/agent-session-publication-fence'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'

/** Join the writer's CAS before a fresh send can stage effects for a closing chat. */
export function requireRunChatMailAdmission(
  db: OrchestrationDb | (() => OrchestrationDb),
  address: string
): void {
  if (!hasRunChatClosePublication()) {
    return
  }
  const id = address.startsWith('chat:') ? address.slice('chat:'.length) : address
  const direct = parseOrcaSessionAddress(id) ?? (isOrcaSessionId(id) ? id : null)
  const target = direct ?? structuredMailboxCustody(address, typeof db === 'function' ? db() : db)
  const session = typeof target === 'object' ? target.sessionId : direct
  if (
    session &&
    isOrcaSessionId(session) &&
    !admitRunChatCloseSource(canonicalOrcaSessionId(session))
  ) {
    throw new OrchestrationError(
      'run_chat_close_pending',
      'This chat is finishing a close. Retry once the close settles. No message was sent.',
      { effectsApplied: false, retryable: true }
    )
  }
}
