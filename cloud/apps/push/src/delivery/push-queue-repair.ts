import type { CloudDatabase as PushDatabase } from '@orca-cloud/cloud-database/cloud-database'
import { reapExpiredHeads, registrationLockKey, seatHead } from './push-queue-heads.js'

export const REPAIR_REGISTRATIONS = 100

// Claims see only marked rows, so this bounds how long one can go unmarked: a revision that does not
// keep the mark may have changed the queue or left the mark on a row it sent, or a head may have
// expired with live rows behind it.
export class PushQueueRepair {
  // Where the last pass stopped, so that a long backlog is covered a slice at a time.
  private cursor = ''

  constructor(private readonly database: PushDatabase) {}

  async run(now: number): Promise<{ deleted: number; saturated: boolean }> {
    const reaped = await reapExpiredHeads(this.database, now)
    const waiting = await this.waitingRegistrations(now)
    for (const row of waiting) {
      if (Number(row.marked)) {
        continue
      }
      const registrationId = String(row.registration_id)
      await this.database.transaction(async (tx) => {
        if (await tx.tryLockScope(registrationLockKey(registrationId))) {
          await seatHead(tx, registrationId, now)
        }
      })
    }
    this.cursor =
      waiting.length < REPAIR_REGISTRATIONS ? '' : String(waiting.at(-1)?.registration_id)
    return reaped
  }

  // One index probe per registration, however many rows wait behind each.
  private async waitingRegistrations(now: number) {
    const next = (after: string): string =>
      `(SELECT registration_id FROM push_delivery_batches WHERE runnable_at IS NULL AND state = 'pending' AND registration_id > ${after} AND expires_at > ? ORDER BY registration_id LIMIT 1)`
    return await this.database.query(
      `WITH RECURSIVE waiting(registration_id, position) AS (
        SELECT ${next('?')}, 1
        UNION ALL
        SELECT ${next('waiting.registration_id')}, position + 1 FROM waiting
        WHERE registration_id IS NOT NULL AND position < ${REPAIR_REGISTRATIONS}
      )
      SELECT registration_id, EXISTS (SELECT 1 FROM push_delivery_batches head WHERE head.registration_id = waiting.registration_id AND head.runnable_at IS NOT NULL AND head.state = 'pending') AS marked
      FROM waiting WHERE registration_id IS NOT NULL ORDER BY position`,
      [this.cursor, now, now]
    )
  }
}
