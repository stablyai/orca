import {
  MailboxWakePolicySchema,
  type MailboxWakePolicy
} from '../../../../../shared/orchestration/mailbox/mailbox-wake-policy'
import type { OrchestrationDb } from '../orchestration-db'

/** Only the direct mailbox's bare lineage-root id, never a bot id or its current Run. */
export function readBotMailboxWakePolicy(
  db: OrchestrationDb,
  sessionId: string
): MailboxWakePolicy | undefined {
  const row = db.db
    .prepare('SELECT wake_policy FROM bot_conversation_acts_for WHERE session_id = ?')
    .get(sessionId)
  if (typeof row?.wake_policy !== 'string') {
    return undefined
  }
  try {
    const parsed = MailboxWakePolicySchema.safeParse(JSON.parse(row.wake_policy))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}
