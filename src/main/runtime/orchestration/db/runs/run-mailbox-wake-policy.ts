import {
  MailboxWakePolicySchema,
  type MailboxWakePolicy
} from '../../../../../shared/orchestration/mailbox/mailbox-wake-policy'
import type { OrchestrationDb } from '../orchestration-db'

/** No row means the ordinary delivery policy. A damaged policy must never strand mail. */
export function readRunMailboxWakePolicy(
  db: OrchestrationDb,
  runId: string
): MailboxWakePolicy | undefined {
  const row = db.db
    .prepare(
      'SELECT every_count AS wakeEvery, deadline_ms AS wakeDeadlineMs FROM run_mailbox_wake_policy WHERE run_id = ?'
    )
    .get(runId)
  if (!row) {
    return undefined
  }
  const parsed = MailboxWakePolicySchema.safeParse(row)
  return parsed.success ? parsed.data : undefined
}
