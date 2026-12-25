// Worker-side SQLite reads and retirement updates for the durable Slack card drain.
import type { ConnectorItemAskTerminalReason } from '../../../shared/connector-item-ask-contract'
import type SyncDatabase from '../../sqlite/sync-database'
import { intentRecordOf } from './bot-item-slack-intents'
import type { BotItemSlackIntentRecord } from './bot-item-slack-origin'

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
  "UPDATE item_slack_intents SET state = 'terminal', terminal_reason = ?, revision = revision + 1, updated_at = ? WHERE item_uid = ? AND cycle = ? AND state = 'open'"
const RETIRE_BINDING =
  "UPDATE item_slack_intents SET state = 'terminal', terminal_reason = ?, revision = revision + 1, updated_at = ? WHERE item_uid != '' AND state = 'open' AND host_id = ? AND source = ? AND external_id = ? AND (? IS NULL OR bot_id = ?)"
const RETIRE_ALL_OPEN =
  "UPDATE item_slack_intents SET state = 'terminal', terminal_reason = ?, revision = revision + 1, updated_at = ? WHERE item_uid != '' AND state = 'open' AND (? IS NULL OR host_id = ?)"

export type SlackIntentRetireTarget =
  | { uid: string; cycle: number }
  | { hostId: string; source: 'slack'; externalId: string; botId?: string }
  | { all: true; hostId?: string }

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
      ? db.prepare(RETIRE_ONE).run(reason, now, t.uid, t.cycle).changes
      : 'all' in t
        ? db.prepare(RETIRE_ALL_OPEN).run(reason, now, t.hostId ?? null, t.hostId ?? null).changes
        : db
            .prepare(RETIRE_BINDING)
            .run(reason, now, t.hostId, t.source, t.externalId, t.botId ?? null, t.botId ?? null)
            .changes
  )
