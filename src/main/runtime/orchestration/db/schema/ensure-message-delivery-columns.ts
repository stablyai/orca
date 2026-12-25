import type { OrchestrationDb } from '../orchestration-db'

export function ensureMessageDeliveryColumns(db: OrchestrationDb['db']): void {
  for (const [table, columns] of [
    // reply_to: the message a reply answers, when its sender named one.
    ['messages', ['answer_sender_snapshot', 'reply_to', 'whole_offer_operation_id']],
    ['federation_relay_items', ['answer_sender_report']],
    ['message_dispatch_provenance', ['sender_snapshot']]
  ] as const) {
    const existing = new Set(
      db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((row) => row.name)
    )
    for (const column of columns) {
      if (!existing.has(column)) {
        db.exec(
          table === 'messages' && column === 'whole_offer_operation_id'
            ? `BEGIN IMMEDIATE;
                 ALTER TABLE ${table} ADD COLUMN ${column} TEXT;
                 UPDATE messages SET whole_offer_operation_id =
                   (SELECT s.operation_id FROM structured_mail_sends s
                     WHERE s.message_id = messages.id
                     ORDER BY s.minted_at_ms ASC
                     LIMIT 1)
                 WHERE id IN (SELECT message_id FROM structured_mail_sends);
                 COMMIT;`
            : `ALTER TABLE ${table} ADD COLUMN ${column} TEXT`
        )
      }
    }
  }
}
