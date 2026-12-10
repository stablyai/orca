import { randomUUID } from 'node:crypto'
import type { OrchestrationDb } from '../orchestration-db'

import type { BotQuotaSample } from '../../../../bots/bot-quota-reading'
import { QUOTA_WAIT_SENDER } from '../messages/message-orca-provenance'

export const QUOTA_WAIT_DURATION_MS = 24 * 60 * 60_000

export const BOT_QUOTA_WAIT_SCHEMA = `
CREATE TABLE IF NOT EXISTS bot_quota_waits (
  id TEXT PRIMARY KEY, caller TEXT NOT NULL, bot TEXT NOT NULL, account TEXT NOT NULL,
  prompt TEXT NOT NULL, seen INTEGER NOT NULL, expires INTEGER NOT NULL, phase TEXT NOT NULL,
  wake_message TEXT, registered_after_sequence INTEGER,
  UNIQUE(caller, bot, prompt)
);
CREATE INDEX IF NOT EXISTS idx_bot_quota_wait_phase ON bot_quota_waits(phase);`

export type QuotaWait = {
  id: string
  caller: string
  bot: string
  account: string
  prompt: string
  seen: number
  expires: number
  registered_after_sequence: number | null
  phase: 'armed' | 'limited' | 'ready' | 'sent' | 'expired'
}

export function quotaWait(db: OrchestrationDb, caller: string, id: string): QuotaWait | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This SELECT returns the quota wait row defined above, or undefined for another caller.
  return db.db.prepare('SELECT * FROM bot_quota_waits WHERE caller=? AND id=?').get(caller, id) as
    | QuotaWait
    | undefined
}

export function registerQuotaWait(
  db: OrchestrationDb,
  caller: string,
  bot: string,
  prompt: string,
  sample: BotQuotaSample,
  now: number
): QuotaWait {
  db.db
    .prepare(
      `INSERT INTO bot_quota_waits (id,caller,bot,account,prompt,seen,expires,phase,registered_after_sequence)
       VALUES(?,?,?,?,?,?,?,?,COALESCE((SELECT seq FROM sqlite_sequence WHERE name='messages'), 0))
       ON CONFLICT(caller,bot,prompt) DO UPDATE SET
         id=excluded.id, account=excluded.account, seen=excluded.seen,
         expires=excluded.expires, phase=excluded.phase, wake_message=NULL,
         registered_after_sequence=excluded.registered_after_sequence
       WHERE bot_quota_waits.phase IN ('sent','expired')`
    )
    .run(
      randomUUID(),
      caller,
      bot,
      sample.account,
      prompt,
      sample.at,
      now + QUOTA_WAIT_DURATION_MS,
      sample.spent ? 'limited' : 'armed'
    )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The unique key selects the row just inserted or retained with the same caller, bot and prompt.
  return db.db
    .prepare('SELECT * FROM bot_quota_waits WHERE caller=? AND bot=? AND prompt=?')
    .get(caller, bot, prompt) as QuotaWait
}

export function pendingQuotaWaits(db: OrchestrationDb): QuotaWait[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Every row comes from the quota wait schema, with its phase further restricted by this SELECT.
  return db.db
    .prepare("SELECT * FROM bot_quota_waits WHERE phase IN ('armed','limited')")
    .all() as QuotaWait[]
}

/** A crash can leave a committed wake without its nudge to an idle coordinator. */
export function undeliveredQuotaWakes(db: OrchestrationDb, now: number): string[] {
  const rows = db.db
    .prepare(`SELECT DISTINCT w.caller FROM bot_quota_waits w JOIN messages m ON m.id=w.wake_message
    WHERE w.phase='ready' AND w.expires>? AND m.read=0 AND m.delivered_at IS NULL
      AND m.pointer_enter_pending=0 AND m.delivery_contract='current_delivery'`)
    .all(now)
  return rows.flatMap((row) => (typeof row.caller === 'string' ? [row.caller] : []))
}

/** Compare-and-set the observation and enqueue its wake in the same durable write. */
export function observeQuotaWait(
  db: OrchestrationDb,
  wait: QuotaWait,
  sample: BotQuotaSample | null,
  now: number
) {
  const expired = now >= wait.expires
  if (!expired && (!sample || sample.account !== wait.account || sample.at <= wait.seen)) {
    return
  }
  const ready = !expired && wait.phase === 'limited' && sample?.available
  const phase = expired ? 'expired' : ready ? 'ready' : sample?.spent ? 'limited' : wait.phase
  return db.commitMessageMutation(() => {
    const changed = db.db
      .prepare('UPDATE bot_quota_waits SET phase=?, seen=? WHERE id=? AND phase=? AND seen=?')
      .run(phase, sample?.at ?? wait.seen, wait.id, wait.phase, wait.seen)
    if (!changed.changes || (!ready && !expired)) {
      return
    }
    const message = db.insertMessage({
      to: wait.caller,
      from: QUOTA_WAIT_SENDER,
      orcaAuthored: 'quota-wait',
      type: 'handoff',
      delegation: false,
      subject: expired ? 'Gemini quota wait expired' : 'Gemini five-hour quota available',
      body: [
        `Target bot:${wait.bot}. Pending work: ${wait.prompt}`,
        expired
          ? 'The wait ended without confirmed recovery. Register again to retry.'
          : `To send this pending work once, run orca automations quota-wait --resume ${wait.id}. If the work already continued, leave it there.`
      ].join('\n')
    })
    db.db.prepare('UPDATE bot_quota_waits SET wake_message=? WHERE id=?').run(message.id, wait.id)
    return message
  })
}
