// A session owner's say over its mail (group rooms): what one pass carries, and cards it no longer wants.

import type { MessageRow } from './db/orchestration-records'
import type { OrchestrationDb } from './db/orchestration-db'
import { selectOrchestrationPointerBatch } from './mailbox/terminal-pointer/mailbox-pointer-eligibility'
import type { StructuredMailboxPointerHost } from './mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import type { QueuedMessageOwed } from '../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'

type Owner = Pick<StructuredMailboxPointerHost, 'narrowBatch' | 'mailHeld'>
type Selection = Omit<Parameters<typeof selectOrchestrationPointerBatch>[0], 'waiters'> & {
  sessionId: string
  offerable: (message: MessageRow) => boolean
}

/** The next mail a pass may offer `sessionId`, narrowed by its owner. Mail the owner ended is
 *  stamped delivered, and selection looks past it, so the pass sees only mail it can carry. */
export function selectOwnedMail(
  deps: {
    host: Owner
    getMessageWaiters: (
      handle: string
    ) => Parameters<typeof selectOrchestrationPointerBatch>[0]['waiters']
  },
  { sessionId, offerable, ...selection }: Selection
): MessageRow[] {
  const { mailboxHandle } = selection
  if (deps.host.mailHeld?.(sessionId, mailboxHandle)) {
    return []
  }
  const waiters = deps.getMessageWaiters(mailboxHandle)
  for (;;) {
    const selected = selectOrchestrationPointerBatch({ ...selection, waiters }).messages.filter(
      offerable
    )
    const narrowed = deps.host.narrowBatch?.(sessionId, selected, mailboxHandle)
    if (!narrowed) {
      return selected
    }
    const { messages, ended } = narrowed
    if (ended.length) {
      selection.db.markAsDelivered(ended, mailboxHandle)
    }
    // Retired mail is progress: look past it; anything else waits for its own edge.
    if (!ended.length || messages.length) {
      return messages
    }
  }
}

/** A waiting card the owner would no longer carry (a stopped group request's mail) is stale, so the
 *  queue withdraws it by the same test a pass retires uncarded mail with, not failing it at handover.
 *  One the owner holds stays in place, unavailable, until its owner takes mail again. */
export function ownerAdjustedOwed(
  owed: QueuedMessageOwed,
  { narrowBatch: narrow, mailHeld }: Owner,
  sessionId: string,
  messageIds: readonly string[],
  db: OrchestrationDb | null,
  mailboxHandle?: string
): QueuedMessageOwed {
  if (owed !== 'owed' || messageIds.length === 0) {
    return owed
  }
  if (mailHeld?.(sessionId, mailboxHandle)) {
    return 'unavailable'
  }
  if (!narrow || !db) {
    return owed
  }
  const rows = messageIds.flatMap((messageId) => db.getMessageById(messageId) ?? [])
  if (!rows.length) {
    return owed
  }
  const narrowed = narrow(sessionId, rows, mailboxHandle)
  if (narrowed.held) {
    return 'unavailable'
  }
  return narrowed.ended.length === rows.length ? 'stale' : owed
}
