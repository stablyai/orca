import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrchestrationMailboxOwner } from './mailbox-owner'

/** Mailboxes a database holds undelivered or unsettled mail for as it opens, direct mail routed to
 *  its owner's mailbox; `settling` ones have mail a chat still holds. Null when it can't be read. */
export function scanRestoredMailboxes(
  db: OrchestrationDb | null,
  owner: Pick<OrchestrationMailboxOwner, 'routeDetachedDirectMessages'>
): { mailboxes: Set<string>; settling: Set<string> } | null {
  let handles: Set<string>
  let settling: Set<string>
  try {
    settling = new Set(db?.structuredMailSends.getStructuredMailSendMailboxes?.())
    // Pointer-phase rows are excluded from the undelivered scan, so they need their own.
    handles = new Set([
      ...(db?.inbox.getUndeliveredUnreadMailboxHandles() ?? []),
      ...(db?.mailboxPointers.getPendingMailboxPointerHandles() ?? []),
      ...settling
    ])
  } catch (error) {
    console.warn('[orchestration] failed to scan restored mailboxes', error)
    return null
  }
  const mailboxes = new Set<string>()
  for (const handle of handles) {
    if (handle.startsWith('run:') || handle.startsWith('dispatch:')) {
      mailboxes.add(handle)
      continue
    }
    try {
      const routed = owner.routeDetachedDirectMessages(handle)
      routed.mailboxes.forEach((mailbox) => mailboxes.add(mailbox.mailboxHandle))
      if (!routed.hasMore) {
        mailboxes.add(handle)
      }
    } catch (error) {
      console.warn(`[orchestration] failed to restore mailbox ${handle}`, error)
      mailboxes.add(handle)
    }
  }
  return { mailboxes, settling }
}
