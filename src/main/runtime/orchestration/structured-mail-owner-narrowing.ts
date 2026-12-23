// A session owner's say over its mail (group rooms): what one pass carries, and cards it no longer wants.

import type { MessageRow } from './db/orchestration-records'
import type { OrchestrationDb } from './db/orchestration-db'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from './db/messages/mailbox-routing-page'
import { selectOrchestrationPointerBatch } from './mailbox/terminal-pointer/mailbox-pointer-eligibility'
import type { StructuredMailboxPointerHost } from './mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import type { QueuedMessageOwed } from '../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'

type Owner = Pick<StructuredMailboxPointerHost, 'narrowBatch' | 'mailHeld'>
type Selection = Omit<
  Parameters<typeof selectOrchestrationPointerBatch>[0],
  'waiters' | 'pastSequence'
> & {
  sessionId: string
  offerable: (message: MessageRow) => boolean
}

/** The next mail a pass may offer `sessionId`, narrowed by its owner. Mail the owner ended is
 *  stamped delivered, and selection looks past it, so the pass sees only mail it can carry. Mail
 *  the owner holds stays undelivered; a full page of it must not hide later mail. */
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
  let pastSequence: number | undefined
  for (;;) {
    const page = selectOrchestrationPointerBatch({
      ...selection,
      waiters,
      pastSequence
    }).messages
    const selected = page.filter(offerable)
    const narrowed = deps.host.narrowBatch?.(sessionId, selected, mailboxHandle)
    const { messages, ended, held } = narrowed ?? { messages: selected, ended: [], held: false }
    if (ended.length) {
      selection.db.markAsDelivered(ended, mailboxHandle)
    }
    const last = page.at(-1)
    if (messages.length || held || !last || page.length < ORCHESTRATION_DELIVERY_BATCH_LIMIT) {
      return messages
    }
    pastSequence = last.sequence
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
