import type SyncDatabase from '../../sqlite/sync-database'
import { BotItemError } from './bot-item-error'
import type { BotItemAddKey, BotItemBotActor, BotItemWriteOutcome } from './bot-items-input'
import { peopleScope } from './bot-items-list-read'
import { itemRecordOf } from './bot-items-rows'
import type { BotItemsTables } from './bot-items-tables'

export class BotItemCreationKeys {
  constructor(
    private readonly db: SyncDatabase,
    private readonly tables: Pick<BotItemsTables, 'columns'>
  ) {}

  /** A hidden or reassigned item must still hold its key without revealing its number. */
  replayAdd(
    ownerBotId: string,
    identity: BotItemAddKey,
    actor: BotItemBotActor
  ): BotItemWriteOutcome | null {
    // A teammate's handoff can land in the owner's Home Chat, outside the sender's list scope.
    const scope = peopleScope(identity)
    const row = this.db
      .prepare(
        `SELECT k.request_hash, k.maker_bot_id, ${this.tables.columns.items}
       FROM item_add_keys k
       LEFT JOIN items ON items.uid = k.item_uid AND items.owner_bot_id = k.owner_bot_id
         AND ((1${scope.sql}) OR (json_extract(items.made_by, '$.botId') = k.maker_bot_id
           AND json_extract(items.made_by, '$.chatId') = ?))
       WHERE k.owner_bot_id = ? AND k.key_hash = ?`
      )
      .get(...scope.args, actor.chatId, ownerBotId, identity.keyHash)
    if (!row) {
      return null
    }
    if (row.maker_bot_id !== actor.botId || row.number == null) {
      throw new BotItemError('not_owner', 'This chat cannot reuse that creation key.')
    }
    const replayed = itemRecordOf(row)
    if (row.request_hash !== identity.requestHash) {
      throw new BotItemError(
        'idempotency_key_conflict',
        `That key was used for a different request. See item ${replayed.number}.`
      )
    }
    return { uid: replayed.uid, created: false, eventId: null, replayed }
  }

  record(
    ownerBotId: string,
    idempotency: BotItemAddKey,
    actor: BotItemBotActor,
    uid: string
  ): void {
    this.db
      .prepare(
        `INSERT INTO item_add_keys (owner_bot_id, key_hash, request_hash, maker_bot_id, item_uid)
           VALUES (?, ?, ?, ?, ?)`
      )
      .run(ownerBotId, idempotency.keyHash, idempotency.requestHash, actor.botId, uid)
  }
}
