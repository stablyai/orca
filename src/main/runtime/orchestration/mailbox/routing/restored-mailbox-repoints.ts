import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrchestrationMailboxOwner } from './mailbox-owner'
import type { MailPointerRepointScheduler } from '../notifications/mail-pointer-repoint-scheduler'

export function scheduleRestoredMessageRepoints(
  db: OrchestrationDb | null,
  mailboxOwner: OrchestrationMailboxOwner,
  scheduler: MailPointerRepointScheduler
): void {
  let handles: Set<string>
  try {
    // Pointer-phase rows are excluded from the undelivered scan, so they need their own.
    handles = new Set([
      ...(db?.getUndeliveredUnreadMailboxHandles?.() ?? []),
      ...(db?.getPendingMailboxPointerHandles?.() ?? []),
      // Delivered mail a chat still holds: what became of it is read on this pass.
      ...(db?.getStructuredMailSendMailboxes?.() ?? [])
    ])
  } catch (error) {
    console.warn('[orchestration] failed to scan restored mailboxes', error)
    return
  }
  for (const handle of handles) {
    try {
      if (handle.startsWith('run:') || handle.startsWith('dispatch:')) {
        scheduler.schedule(handle)
        continue
      }
      const routed = mailboxOwner.routeDetachedDirectMessages(handle)
      for (const mailbox of routed.mailboxes) {
        scheduler.schedule(mailbox.mailboxHandle)
      }
      if (!routed.hasMore) {
        scheduler.schedule(handle)
      }
    } catch (error) {
      console.warn(`[orchestration] failed to restore mailbox ${handle}`, error)
      scheduler.schedule(handle)
    }
  }
}
