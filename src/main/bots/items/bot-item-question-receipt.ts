import { createHash } from 'node:crypto'
import { slackPlaceOf } from '../../../shared/connectors/slack-mirror-state'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { Reminder } from './bot-item-reminders'

/** A posted ID alone cannot prove the body. Match the same message in an authorized thread read. */
export function verifyReadBackQuestions(
  db: OrchestrationDb,
  sessionId: string,
  externalId: string,
  result: Record<string, unknown>,
  live: (event: Reminder) => boolean
) {
  const place = slackPlaceOf(externalId)
  if (!place?.threadTs) {
    return
  }
  const prefix = `slack:${place.teamId}:${place.channelId}:`
  const target = result.target
  if (
    !target ||
    typeof target !== 'object' ||
    !('ref' in target) ||
    target.ref !== prefix + place.threadTs ||
    !Array.isArray(result.messages)
  ) {
    return
  }
  for (const message of result.messages) {
    if (
      message?.app !== true ||
      typeof message.text !== 'string' ||
      typeof message.ref !== 'string' ||
      !message.ref.startsWith(prefix)
    ) {
      continue
    }
    const id = message.ref.slice(prefix.length)
    if (!/^\d{10}\.\d{6}$/.test(id) || id === place.threadTs) {
      continue
    }
    const hash = createHash('sha256').update(message.text).digest('hex')
    const row = db.db
      .prepare(`SELECT r.mail,r.facts FROM item_reminders r JOIN item_reply_receipts p ON r.mail=p.mail
 WHERE p.thread=? AND p.message=? AND p.hash=? AND r.verification='pending_verification'`)
      .get(externalId, id, hash)
    if (!row) {
      continue
    }
    const event: Reminder = JSON.parse(String(row.facts))
    if (
      event.status !== 'needs_you' ||
      event.askHash !== hash ||
      event.binding.sessionId !== sessionId ||
      event.binding.externalId !== externalId ||
      Number(id) * 1000 < event.occurredAt ||
      !live(event)
    ) {
      continue
    }
    db.db
      .prepare(
        "UPDATE item_reminders SET verification='covered',covered_by=? WHERE mail=? AND covered_by IS NULL"
      )
      .run(id, String(row.mail))
  }
}
