import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { admitRunChatMailboxSource } from '../../../../orchestration/mailbox/routing/run-chat-mail-custody'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  hasRunChatClosePublication,
  holdRunChatAttachmentAdmission
} from '../../../../agent-session/agent-session-publication-fence'

/** Join the writer's CAS before a fresh send can stage effects for a closing chat. */
export function requireRunChatMailAdmission(
  db: OrchestrationDb | (() => OrchestrationDb),
  address: string
): void {
  if (!admitRunChatMailboxSource(db, address)) {
    throw runChatClosePending()
  }
}

export function runChatMailAdmission(
  db: OrchestrationDb,
  from: string,
  to: string
): (() => void) | undefined {
  return hasRunChatClosePublication()
    ? () => {
        requireRunChatMailAdmission(db, to)
        requireRunChatMailAdmission(db, from)
      }
    : undefined
}

function runChatClosePending() {
  return new OrchestrationError(
    'run_chat_close_pending',
    'This chat is finishing a close. Retry once the close settles. No message was sent.',
    { effectsApplied: false, retryable: true }
  )
}

export function runChatAttachmentAdmission() {
  let release: (() => void) | undefined
  return {
    protect: (chat: string) => {
      if (!isOrcaSessionId(chat)) {
        return
      }
      const held = holdRunChatAttachmentAdmission(canonicalOrcaSessionId(chat))
      if (!held) {
        throw runChatClosePending()
      }
      release?.()
      release = held
    },
    [Symbol.dispose]: () => release?.()
  }
}
