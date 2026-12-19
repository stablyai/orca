import type { OrchestrationDb } from '../orchestration-db'
import type { MailboxPointerReservationTarget } from './mailbox-pointer-enter-state'

/** Unread mail whose pointer this terminal process took in its current working stretch; the queued
 *  pointer's `check` reads later mail too. */
export function hasUnreadMailTakenByPointerTarget(
  this: OrchestrationDb,
  toHandle: string,
  target: MailboxPointerReservationTarget,
  workingStartedAtEpochMs: number | null
): boolean {
  if (workingStartedAtEpochMs === null) {
    return false
  }
  return (
    this.db
      .prepare(
        `SELECT 1 FROM messages
         WHERE to_handle = ? AND read = 0 AND delivered_at IS NOT NULL
           AND delivery_contract = 'current_delivery'
           AND pointer_pty_id = ? AND pointer_process_incarnation = ?
           AND CAST(ROUND((julianday(delivered_at) - 2440587.5) * 86400000) AS INTEGER) >= ?
         LIMIT 1`
      )
      .get(toHandle, target.ptyId, target.processIncarnation, workingStartedAtEpochMs) !== undefined
  )
}

/** Orca pressed the PTY's Stop: a pointer it took no longer covers later mail. */
export function retireMailboxPointerTakesForPty(this: OrchestrationDb, ptyId: string): void {
  this.db
    .prepare(
      `UPDATE messages
       SET pointer_pty_id = NULL, pointer_process_incarnation = NULL
       WHERE read = 0 AND pointer_enter_pending = 0 AND pointer_pty_id = ?`
    )
    .run(ptyId)
}

export type MailboxPointerTakeMethods = {
  hasUnreadMailTakenByPointerTarget: typeof hasUnreadMailTakenByPointerTarget
  retireMailboxPointerTakesForPty: typeof retireMailboxPointerTakesForPty
}

export function attachMailboxPointerTakes(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    hasUnreadMailTakenByPointerTarget,
    retireMailboxPointerTakesForPty
  })
}
