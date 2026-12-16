import type { HeavyCommandDatabase } from './heavy-command-database'
import { readHeavyCommandRecords } from './heavy-command-record'
import { heavyCommandOwnerExited } from './heavy-command-owner'

export async function pruneExitedHeavyCommands(database: HeavyCommandDatabase): Promise<void> {
  const now = Date.now()
  for (const record of readHeavyCommandRecords(database.connection)) {
    if (
      !(await heavyCommandOwnerExited(
        record.job.ownerPid,
        record.ownerMarker,
        record.updatedAt,
        now
      ))
    ) {
      continue
    }
    // A crashed wrapper may have spawned a child before registering its PID.
    if (record.job.state === 'starting' && record.job.processPid === null) {
      continue
    }
    if (
      record.job.processPid !== null &&
      !(await heavyCommandOwnerExited(
        record.job.processPid,
        record.processMarker,
        record.updatedAt,
        now
      ))
    ) {
      continue
    }
    await database.write((db) => {
      db.prepare(
        'DELETE FROM heavy_command_jobs WHERE id = ? AND lease_token = ? AND updated_at = ?'
      ).run(record.job.id, record.leaseToken, record.updatedAt)
    })
  }
}
