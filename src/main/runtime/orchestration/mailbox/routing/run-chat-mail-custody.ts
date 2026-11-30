import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '../../../../../shared/agent-session/identity/orca-session-address'
import {
  admitRunChatCloseSource,
  hasRunChatClosePublication,
  runChatClosePublicationClaimed
} from '../../../agent-session/agent-session-publication-fence'
import { canonicalOrcaSessionId } from '../../addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  handleLessCoordinatorSessionId,
  structuredMailboxCustody
} from './structured-session-mail-target'

function sessionForMailbox(db: OrchestrationDb | (() => OrchestrationDb), address: string) {
  const id = address.startsWith('chat:') ? address.slice('chat:'.length) : address
  const direct = parseOrcaSessionAddress(id) ?? (isOrcaSessionId(id) ? id : null)
  if (direct) {
    return canonicalOrcaSessionId(direct)
  }
  const current = typeof db === 'function' ? db() : db
  if (address.startsWith('run:')) {
    const run = current.getRun(address.slice('run:'.length))
    const coordinator = run && handleLessCoordinatorSessionId(run)
    if (coordinator) {
      return canonicalOrcaSessionId(coordinator)
    }
  }
  const target = structuredMailboxCustody(address, current)
  return typeof target === 'object' && isOrcaSessionId(target.sessionId)
    ? canonicalOrcaSessionId(target.sessionId)
    : null
}

/** An accepted row can stay at its source while publication is unresolved. */
export function runChatMailboxHeld(db: OrchestrationDb, address: string): boolean {
  if (!hasRunChatClosePublication()) {
    return false
  }
  const sessionId = sessionForMailbox(db, address)
  return sessionId !== null && runChatClosePublicationClaimed(sessionId)
}

/** The last synchronous cut before a local source mutation or an asynchronous custody lease. */
export function admitRunChatMailboxSource(
  db: OrchestrationDb | (() => OrchestrationDb),
  address: string
): boolean {
  if (!hasRunChatClosePublication()) {
    return true
  }
  const sessionId = sessionForMailbox(db, address)
  return sessionId === null || admitRunChatCloseSource(sessionId)
}
