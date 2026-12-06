import type { OrchestrationDb } from '../orchestration-db'

// Private submission receipts; intentionally not part of ordinary mailbox delivery.
export const FENCED_DISPATCH_MAIL_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS fenced_dispatch_mail (
  operation_id  TEXT PRIMARY KEY,
  message_id    TEXT NOT NULL UNIQUE,
  recipient_key TEXT NOT NULL,
  actor_issuer  TEXT NOT NULL,
  actor_subject TEXT NOT NULL,
  actor_label   TEXT NOT NULL,
  body          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fenced_dispatch_mail_recipient
  ON fenced_dispatch_mail(recipient_key);

`

export function migrateV52(this: OrchestrationDb, current: number): void {
  if (current >= 52) {
    return
  }
  this.db.exec(FENCED_DISPATCH_MAIL_SCHEMA_SQL)
}
