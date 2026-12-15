import { structuredMailboxCustody } from '../../mailbox/routing/structured-session-mail-target'
import { resolveReplyRecipient } from '../../../rpc/methods/orchestration/messaging/recipient-routing'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { ChatEndDeps } from '../lifecycle/chat-end'

export function senderIdentity(deps: ChatEndDeps, db: OrchestrationDb, to: string) {
  const target = structuredMailboxCustody(to, db)
  if (typeof target === 'object') {
    return target.sessionId
  }
  const terminal = deps.terminals.resolveTerminal(to)
  return terminal ? `pty:${terminal.ptyId}` : undefined
}

export function resolveSender(
  deps: ChatEndDeps,
  db: OrchestrationDb,
  from: string,
  originalRunId: string
): { key: string; to: string; runId: string | undefined } | 'unverifiable' | null {
  try {
    const recipient = resolveReplyRecipient({
      runtime: deps.runtime,
      db,
      originalFrom: from,
      originalRunId,
      terminalRecipient: null
    })
    const key = senderIdentity(deps, db, recipient.to)
    if (key) {
      return { ...recipient, key }
    }
    if (deps.runtime.hasMessageWaiterFor(recipient.to, 'escalation')) {
      return { ...recipient, key: recipient.to }
    }
    return structuredMailboxCustody(recipient.to, db) === 'unverifiable' ? 'unverifiable' : null
  } catch (error) {
    if (error instanceof OrchestrationError && structuredMailboxCustody(from, db) === 'elsewhere') {
      return null
    }
    return 'unverifiable'
  }
}
