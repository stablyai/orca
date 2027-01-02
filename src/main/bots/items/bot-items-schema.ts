// The bot items file: forward-only migrations by `user_version`, each one transaction, and its rows'
// shapes. A newer Orca's file opens read-only unless every step this build lacks left its floor alone.
import type SyncDatabase from '../../sqlite/sync-database'
import {
  migrateSqliteSchema,
  type SqliteMigration,
  type SqliteSchemaAccess
} from '../../sqlite/sqlite-schema-write-floor'
import { ensureActiveItemLinksTable } from './bot-items-cleanup-holds-read'
import { ensureItemSlackIntentsTable } from './bot-item-slack-intents'
import {
  BOT_ITEMS_ITEM_LINK_STEP,
  BOT_ITEMS_NEEDS_YOU_ACCOUNTS_INDEX_STEP,
  BOT_ITEMS_PR_WATCH_STEP,
  BOT_ITEMS_REASSIGN_STEP,
  ensureItemsAccountsColumn,
  NEEDS_YOU_COVERING_INDEXES_SQL,
  SHARING_PREVIEW_CATCHUP_STEP
} from './bot-items-accounts-column'
import type {
  BotItemActor,
  BotItemChatKind,
  BotItemLinkKind,
  BotItemStatus
} from '../../../shared/bots/items/bot-items'

/** Steps 1-4, which v1.4.287 and earlier know; nothing more goes here. */
const BOT_ITEMS_STEPS_THROUGH_4: readonly SqliteMigration[] = [
  {
    raisesWriteFloor: true,
    sql: `
  CREATE TABLE items (
    uid TEXT PRIMARY KEY,
    number INTEGER NOT NULL UNIQUE,
    owner_bot_id TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    source TEXT NOT NULL,
    made_by TEXT,
    title TEXT NOT NULL,
    description TEXT,
    done_means TEXT,
    status TEXT NOT NULL CHECK(status IN ('planned','working','needs_you','done','canceled')),
    -- Needs you: the comment that asks the owner.
    question_event INTEGER,
    close_note TEXT,
    version INTEGER NOT NULL,
    last_event_id INTEGER NOT NULL,
    last_activity_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    closed_at INTEGER
  );
  CREATE INDEX idx_items_owner_open ON items(owner_bot_id, status, last_activity_at DESC);

  CREATE TABLE item_links (
    item_uid TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('dispatch','pr','url','file')),
    ref TEXT NOT NULL,
    added_event INTEGER NOT NULL,
    PRIMARY KEY (item_uid, kind, ref)
  );
  CREATE INDEX idx_item_links_ref ON item_links(kind, ref);

  CREATE TABLE item_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_uid TEXT NOT NULL,
    kind TEXT NOT NULL,
    actor TEXT NOT NULL,
    data TEXT NOT NULL,
    -- A change the item's own chat didn't make mails that chat. owed: the mail is not in the
    -- orchestration DB yet; sent: it is.
    mail TEXT CHECK(mail IN ('owed','sent')),
    -- The first event of the write this one came in: one write mails each chat once.
    action INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_item_events_mail_owed ON item_events(action) WHERE mail = 'owed';
  CREATE INDEX idx_item_events_item ON item_events(item_uid, id);
  `
  },
  // The bot list's Needs you counts read only those items, and item views read who last wrote
  // besides the owner from the item row. Older builds would leave the backfilled column stale.
  {
    raisesWriteFloor: true,
    sql: `
  CREATE INDEX idx_items_needs_you ON items(owner_bot_id, last_activity_at) WHERE status = 'needs_you';
  ALTER TABLE items ADD COLUMN others_last_event_id INTEGER NOT NULL DEFAULT 0;
  UPDATE items SET others_last_event_id = COALESCE((SELECT MAX(id) FROM item_events
    WHERE item_uid = items.uid AND json_extract(actor, '$.kind') != 'owner'), 0);
  `
  },
  // The owner's snooze: hidden from its group until then, keeping its status. The Needs you counts read
  // it too, so their index covers it.
  // Writers must clear it on a new question, a comment, a status change or a close; an older build
  // wouldn't, and the item would stay hidden.
  {
    raisesWriteFloor: true,
    sql: `
  ALTER TABLE items ADD COLUMN snoozed_until INTEGER;
  DROP INDEX idx_items_needs_you;
  CREATE INDEX idx_items_needs_you ON items(owner_bot_id, last_activity_at, snoozed_until)
    WHERE status = 'needs_you';
  `
  },
  // Waiting, which keeps the status event saying what it waits on, and links to automations (waits).
  // SQLite changes a CHECK only by copying the table.
  {
    raisesWriteFloor: true,
    sql: `
  CREATE TABLE items_next (
    uid TEXT PRIMARY KEY,
    number INTEGER NOT NULL UNIQUE,
    owner_bot_id TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    source TEXT NOT NULL,
    made_by TEXT,
    title TEXT NOT NULL,
    description TEXT,
    done_means TEXT,
    status TEXT NOT NULL
      CHECK(status IN ('planned','working','waiting','needs_you','done','canceled')),
    question_event INTEGER,
    close_note TEXT,
    version INTEGER NOT NULL,
    last_event_id INTEGER NOT NULL,
    last_activity_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    closed_at INTEGER,
    others_last_event_id INTEGER NOT NULL DEFAULT 0,
    snoozed_until INTEGER,
    -- Waiting: the status event whose note says what it waits on.
    wait_event INTEGER
  );
  INSERT INTO items_next (uid, number, owner_bot_id, chat_id, source, made_by, title, description,
    done_means, status, question_event, close_note, version, last_event_id, last_activity_at,
    created_at, updated_at, closed_at, others_last_event_id, snoozed_until)
  SELECT uid, number, owner_bot_id, chat_id, source, made_by, title, description, done_means, status,
    question_event, close_note, version, last_event_id, last_activity_at, created_at, updated_at,
    closed_at, others_last_event_id, snoozed_until FROM items;
  DROP TABLE items;
  ALTER TABLE items_next RENAME TO items;
  CREATE INDEX idx_items_owner_open ON items(owner_bot_id, status, last_activity_at DESC);
  CREATE INDEX idx_items_needs_you ON items(owner_bot_id, last_activity_at, snoozed_until)
    WHERE status = 'needs_you';

  CREATE TABLE item_links_next (
    item_uid TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('dispatch','pr','url','file','automation')),
    ref TEXT NOT NULL,
    added_event INTEGER NOT NULL,
    PRIMARY KEY (item_uid, kind, ref)
  );
  INSERT INTO item_links_next SELECT item_uid, kind, ref, added_event FROM item_links;
  DROP TABLE item_links;
  ALTER TABLE item_links_next RENAME TO item_links;
  CREATE INDEX idx_item_links_ref ON item_links(kind, ref);
  `
  }
]

const ITEM_ADD_KEYS_SQL = `CREATE TABLE IF NOT EXISTS item_add_keys (
  owner_bot_id TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  maker_bot_id TEXT NOT NULL,
  item_uid TEXT NOT NULL UNIQUE,
  PRIMARY KEY (owner_bot_id, key_hash)
) WITHOUT ROWID;`

/** A preview tied keys to the item row. A move can leave reassigned items behind. */
export function prepareMovedItemKeys(db: SyncDatabase): void {
  if (db.prepare("SELECT 1 FROM pragma_foreign_key_list('item_add_keys')").get()) {
    db.exec(`ALTER TABLE item_add_keys RENAME TO item_add_keys_preview;
      ${ITEM_ADD_KEYS_SQL}
      INSERT INTO item_add_keys SELECT * FROM item_add_keys_preview;
      DROP TABLE item_add_keys_preview;`)
  }
}

/** Steps 5-6 match main (#56247, #56615); step 7 catches up older sharing-numbered v5/v6 files;
 *  step 8 rebuilds the Needs you covering indexes to include acts_for_accounts; step 9 lets an item
 *  link another. Step 10 adds creation keys without raising the write floor. */
export const BOT_ITEMS_MIGRATIONS: readonly SqliteMigration[] = [
  ...BOT_ITEMS_STEPS_THROUGH_4,
  BOT_ITEMS_REASSIGN_STEP,
  BOT_ITEMS_PR_WATCH_STEP,
  SHARING_PREVIEW_CATCHUP_STEP,
  BOT_ITEMS_NEEDS_YOU_ACCOUNTS_INDEX_STEP,
  BOT_ITEMS_ITEM_LINK_STEP,
  {
    raisesWriteFloor: false,
    sql: ITEM_ADD_KEYS_SQL,
    apply(db) {
      // A v9 preview had creation keys in place of the item-link migration.
      if (
        db.pragma('user_version', { simple: true }) === 9 &&
        db
          .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'item_add_keys'")
          .get()
      ) {
        db.exec(BOT_ITEMS_ITEM_LINK_STEP.sql)
      }
      db.exec(ITEM_ADD_KEYS_SQL)
    }
  }
]

// Indexes only, applied on every open rather than as a step: a step would make this file read-only
// to the previous release. Cross-bot queries read live items of one status from the index alone.
const BOT_ITEMS_INDEX_SQL = `
  DROP INDEX IF EXISTS idx_items_needs_you;
  ${NEEDS_YOU_COVERING_INDEXES_SQL}
  CREATE INDEX IF NOT EXISTS idx_items_working ON items(uid) WHERE status = 'working';
  CREATE INDEX IF NOT EXISTS idx_items_waiting ON items(wait_event, uid) WHERE status = 'waiting';
  CREATE INDEX IF NOT EXISTS idx_items_planned_activity ON items(owner_bot_id, MAX(last_activity_at, COALESCE(snoozed_until, last_activity_at)) ASC, number ASC) WHERE status = 'planned';
  CREATE INDEX IF NOT EXISTS idx_items_planned_owner_activity ON items(owner_bot_id, MAX(last_activity_at, COALESCE(snoozed_until, last_activity_at)) ASC, number ASC) WHERE status = 'planned' AND acts_for_accounts IS NULL;
  CREATE INDEX IF NOT EXISTS idx_item_events_item_mail_owed ON item_events(item_uid) WHERE mail = 'owed';
  CREATE INDEX IF NOT EXISTS idx_item_events_waiting_check_back ON item_events(item_uid, id) WHERE kind = 'commented' AND json_extract(actor, '$.kind') = 'orca' AND json_extract(actor, '$.why') = 'check_back';`

const ACTIVE_ITEM_LINKS_TRIGGERS_SQL = `
  CREATE INDEX IF NOT EXISTS idx_active_item_links_uid
    ON active_item_links(item_uid);
  CREATE INDEX IF NOT EXISTS idx_active_item_links_pr_nocase
    ON active_item_links(kind, ref COLLATE NOCASE) WHERE kind = 'pr';

  CREATE TRIGGER IF NOT EXISTS trg_active_item_links_link_insert
  AFTER INSERT ON item_links
  WHEN EXISTS (
    SELECT 1 FROM items WHERE uid = NEW.item_uid AND status NOT IN ('done', 'canceled')
  ) OR EXISTS (
    SELECT 1 FROM item_events WHERE item_uid = NEW.item_uid AND mail = 'owed'
  )
  BEGIN
    INSERT OR IGNORE INTO active_item_links(kind, ref, item_uid)
    VALUES (NEW.kind, NEW.ref, NEW.item_uid);
  END;

  CREATE TRIGGER IF NOT EXISTS trg_active_item_links_link_delete
  AFTER DELETE ON item_links
  BEGIN
    DELETE FROM active_item_links
     WHERE kind = OLD.kind AND ref = OLD.ref AND item_uid = OLD.item_uid;
  END;

  CREATE TRIGGER IF NOT EXISTS trg_active_item_links_item_reopen
  AFTER UPDATE OF status ON items
  WHEN OLD.status IN ('done', 'canceled') AND NEW.status NOT IN ('done', 'canceled')
  BEGIN
    INSERT OR IGNORE INTO active_item_links(kind, ref, item_uid)
    SELECT kind, ref, item_uid FROM item_links WHERE item_uid = NEW.uid;
  END;

  CREATE TRIGGER IF NOT EXISTS trg_active_item_links_item_close
  AFTER UPDATE OF status ON items
  WHEN OLD.status NOT IN ('done', 'canceled') AND NEW.status IN ('done', 'canceled')
  BEGIN
    DELETE FROM active_item_links
     WHERE item_uid = NEW.uid
       AND NOT EXISTS (SELECT 1 FROM item_events WHERE item_uid = NEW.uid AND mail = 'owed');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_active_item_links_item_delete
  AFTER DELETE ON items
  BEGIN
    DELETE FROM active_item_links WHERE item_uid = OLD.uid;
  END;

  DROP TRIGGER IF EXISTS trg_active_item_links_event_owed;
  CREATE TRIGGER trg_active_item_links_event_owed
  AFTER INSERT ON item_events
  WHEN NEW.mail = 'owed'
    AND EXISTS (SELECT 1 FROM items WHERE uid = NEW.item_uid AND status IN ('done', 'canceled'))
    AND NOT EXISTS (SELECT 1 FROM active_item_links WHERE item_uid = NEW.item_uid LIMIT 1)
  BEGIN
    INSERT OR IGNORE INTO active_item_links(kind, ref, item_uid)
    SELECT kind, ref, item_uid FROM item_links WHERE item_uid = NEW.item_uid;
  END;

  DROP TRIGGER IF EXISTS trg_active_item_links_event_sent;
  CREATE TRIGGER trg_active_item_links_event_sent
  AFTER UPDATE OF mail ON item_events
  WHEN OLD.mail = 'owed'
    AND NEW.mail IS NOT 'owed'
    AND EXISTS (SELECT 1 FROM items WHERE uid = NEW.item_uid AND status IN ('done', 'canceled'))
    AND NOT EXISTS (SELECT 1 FROM item_events WHERE item_uid = NEW.item_uid AND mail = 'owed')
  BEGIN
    DELETE FROM active_item_links WHERE item_uid = NEW.item_uid;
  END;

  DROP TRIGGER IF EXISTS trg_active_item_links_event_delete;
  CREATE TRIGGER trg_active_item_links_event_delete
  AFTER DELETE ON item_events
  WHEN OLD.mail = 'owed'
    AND EXISTS (SELECT 1 FROM items WHERE uid = OLD.item_uid AND status IN ('done', 'canceled'))
    AND NOT EXISTS (SELECT 1 FROM item_events WHERE item_uid = OLD.item_uid AND mail = 'owed')
  BEGIN
    DELETE FROM active_item_links WHERE item_uid = OLD.item_uid;
  END;
`

/** Runs the steps a file lacks. A newer build's file gets none of this build's open-time DDL: its
 *  schema is that build's, and an older trigger or index would undo it. */
export function migrateBotItems(db: SyncDatabase): SqliteSchemaAccess {
  const access = migrateSqliteSchema(db, BOT_ITEMS_MIGRATIONS)
  if (access === 'current') {
    ensureItemsAccountsColumn(db)
    db.exec(BOT_ITEMS_INDEX_SQL)
    ensureActiveItemLinksTable(db, ACTIVE_ITEM_LINKS_TRIGGERS_SQL)
    ensureItemSlackIntentsTable(db)
  }
  return access
}

export type BotItemSource = { kind: BotItemChatKind; title: string | null }

export type BotItemMadeBy = { botId: string; chatId: string }

/** An item row as stored. */
export type BotItemRecord = {
  uid: string
  number: number
  ownerBotId: string
  assigneeKind: 'owner' | null
  reassignEvent: number | null
  chatId: string
  source: BotItemSource
  madeBy: BotItemMadeBy | null
  /** The teammates it is for, by Orca account, sorted; null: the owner's. */
  actsForAccounts: readonly string[] | null
  title: string
  description: string | null
  doneMeans: string | null
  status: BotItemStatus
  questionEvent: number | null
  /** Waiting: the status event that set it, whose note is what it waits on. */
  waitEvent: number | null
  closeNote: string | null
  /** The owner snoozed it until then; a new question, a close or the owner's own move clears it. */
  snoozedUntil: number | null
  version: number
  lastEventId: number
  lastActivityAt: number
  createdAt: number
  updatedAt: number
  closedAt: number | null
}

export type BotItemLinkRecord = {
  itemUid: string
  kind: BotItemLinkKind
  ref: string
  addedEvent: number
}

export type BotItemEventRecord = {
  id: number
  itemUid: string
  kind: string
  actor: BotItemActor
  data: Record<string, unknown>
  createdAt: number
}

/** One owed mail: what one write changed on one chat's items. Its id is its first event's. */
export type BotItemMail = {
  id: number
  ownerBotId: string
  chatId: string
  /** The bot's other chat whose question this answers: the mail goes there while it takes mail. */
  askedByChatId?: string | null
  /** `workIsFor`: whom the item was made for, where its `made` event kept it. */
  changes: { event: BotItemEventRecord; item: BotItemRecord; workIsFor?: unknown }[]
}

export type BotItemReassignTarget =
  | { kind: 'bot'; botId: string; name: string | null; chatId?: string; source?: BotItemSource }
  | { kind: 'owner' }

export type BotItemReassignOptions = {
  note?: string
  expectedVersion?: number
  fromBotId?: string
  fromBotName?: string | null
  fromBotFolder?: string
}
