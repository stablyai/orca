// Worker-side SQLite reads and retirement updates for the durable Slack card drain.
import type { ConnectorItemAskTerminalReason } from '#shared/connectors/connector-item-ask-contract'
import type SyncDatabase from '../../sqlite/sync-database'
import { intentRecordOf } from './bot-item-slack-intents'
import type { BotItemCardSource, BotItemSlackIntentRecord } from './bot-item-slack-origin'

const DIRTY_PAGE_SQL = `SELECT * FROM item_slack_intents
  WHERE item_uid != '' AND revision > acked_revision
    AND account_id = ? AND host_id = ?
    AND (item_uid > ? OR (item_uid = ? AND cycle > ?))
  ORDER BY item_uid ASC, cycle ASC LIMIT ?`
const OPEN_PAGE_SQL = `SELECT * FROM item_slack_intents
  WHERE item_uid != '' AND state = 'open'
    AND (item_uid > ? OR (item_uid = ? AND cycle > ?))
  ORDER BY item_uid ASC, cycle ASC LIMIT ?`
const RETIRE_ONE =
  "UPDATE item_slack_intents SET state = 'terminal', terminal_reason = ?, revision = revision + 1, updated_at = ? WHERE item_uid = ? AND cycle = ? AND revision = ? AND state = 'open'"
const RETIRE_BINDING =
  "UPDATE item_slack_intents SET state = 'terminal', terminal_reason = ?, revision = revision + 1, updated_at = ? WHERE item_uid != '' AND state = 'open' AND host_id = ? AND source = ? AND external_id = ? AND (? IS NULL OR bot_id = ?)"

type SlackIntentRetireTarget =
  /** At the revision that was judged: a newer question on the same card stays. */
  | { uid: string; cycle: number; revision: number }
  | { hostId: string; source: BotItemCardSource; externalId: string; botId?: string }

export const readDirtySlackIntentsPage = (
  db: SyncDatabase,
  accountId: string,
  hostId: string,
  afterUid = '',
  afterCycle = 0,
  limit = 100
): BotItemSlackIntentRecord[] =>
  db
    .prepare(DIRTY_PAGE_SQL)
    .all(accountId, hostId, afterUid, afterUid, afterCycle, limit)
    .map(intentRecordOf)

export const readOpenSlackIntents = (
  db: SyncDatabase,
  limit = 200,
  afterUid = '',
  afterCycle = 0
): BotItemSlackIntentRecord[] =>
  db.prepare(OPEN_PAGE_SQL).all(afterUid, afterUid, afterCycle, limit).map(intentRecordOf)

export const retireSlackIntents = (
  db: SyncDatabase,
  t: SlackIntentRetireTarget,
  reason: ConnectorItemAskTerminalReason = 'moved_on',
  now = Date.now()
): number =>
  Number(
    'uid' in t
      ? db.prepare(RETIRE_ONE).run(reason, now, t.uid, t.cycle, t.revision).changes
      : db
          .prepare(RETIRE_BINDING)
          .run(reason, now, t.hostId, t.source, t.externalId, t.botId ?? null, t.botId ?? null)
          .changes
  )
