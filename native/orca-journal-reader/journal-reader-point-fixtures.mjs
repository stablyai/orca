import { constants, zstdCompressSync } from 'node:zlib'
import { POINT_ITEM_OPERATIONS, seedPointItems } from './journal-reader-point-items-fixtures.mjs'
import {
  POINT_CONT_OPERATIONS,
  seedPointContinuation
} from './journal-reader-point-cont-fixtures.mjs'
import { POINT_INPUT_OPERATIONS, seedPointInputs } from './journal-reader-point-inputs-fixtures.mjs'
import {
  POINT_CONSUMER_OPERATIONS,
  seedPointConsumers
} from './journal-reader-point-consumers-fixtures.mjs'
import {
  POINT_STATUS_OPERATIONS,
  seedPointStatus
} from './journal-reader-point-status-fixtures.mjs'

export function seedPointReads(db) {
  db.exec(`
    ALTER TABLE journal_chat_state ADD COLUMN queue_latest_stop_json TEXT;
    ALTER TABLE journal_chat_state ADD COLUMN context_boundary INTEGER NOT NULL DEFAULT 3;
    ALTER TABLE journal_chat_state ADD COLUMN last_sequence INTEGER NOT NULL DEFAULT 12;
    ALTER TABLE journal_chat_state ADD COLUMN retained_sequence INTEGER NOT NULL DEFAULT 2;
    ALTER TABLE journal_chat_state ADD COLUMN highest_fence INTEGER NOT NULL DEFAULT 9;
    ALTER TABLE journal_chat_state ADD COLUMN last_activity_at REAL NOT NULL DEFAULT 10.5;
    ALTER TABLE journal_chat_state ADD COLUMN history_origin_json TEXT;
    ALTER TABLE journal_chat_state ADD COLUMN queue_revision INTEGER NOT NULL DEFAULT 6;
    ALTER TABLE journal_queue_cards ADD COLUMN state TEXT NOT NULL DEFAULT 'waiting';
    CREATE INDEX journal_queue_order ON journal_queue_cards (session_id, epoch, state);
    ALTER TABLE journal_submission_attempts ADD COLUMN dispatch_state TEXT NOT NULL DEFAULT 'accepted';
    ALTER TABLE journal_submission_attempts ADD COLUMN codex_thread_id TEXT;
    CREATE INDEX journal_submission_codex_turn ON journal_submission_attempts (session_id, epoch, codex_thread_id);
    ALTER TABLE journal_submission_attempts ADD COLUMN ordinal INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE journal_submission_attempts ADD COLUMN accepted_sequence INTEGER NOT NULL DEFAULT 8;
    CREATE TABLE journal_send_receipts (
      session_id TEXT NOT NULL, epoch TEXT NOT NULL, message_id TEXT NOT NULL, payload_json TEXT NOT NULL
    );
    INSERT INTO journal_send_receipts VALUES
      ('sess-a', 'epoch-a', 'msg-1', '{"cursor":{"epoch":"epoch-a","sequence":8},"clientMessageId":"msg-1"}');
    CREATE TABLE journal_items (
      session_id TEXT NOT NULL, epoch TEXT NOT NULL, item_id TEXT NOT NULL, hidden INTEGER NOT NULL,
      owner_fence INTEGER NOT NULL, execution_owner INTEGER,
      sequence INTEGER NOT NULL DEFAULT 8, context_clear INTEGER NOT NULL DEFAULT 0,
      root INTEGER NOT NULL DEFAULT 1, turn_scope_kind TEXT, opener_item_id TEXT,
      ordinal INTEGER NOT NULL DEFAULT 0, turn_marker INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL DEFAULT '{}', kind TEXT, turn_id TEXT, codex_thread_id TEXT, codex_turn_id TEXT,
      revision INTEGER NOT NULL DEFAULT 1, lifecycle_state TEXT, output_blob BLOB, wire_version INTEGER,
      wire_bytes INTEGER, wire_json TEXT, wire_blob BLOB, detail_json TEXT,
      PRIMARY KEY (session_id, epoch, item_id)
    );
    CREATE TABLE journal_item_aliases (
      session_id TEXT NOT NULL, epoch TEXT NOT NULL, provider_item_id TEXT NOT NULL,
      item_id TEXT NOT NULL, echo_declared INTEGER NOT NULL, echo_json TEXT,
      PRIMARY KEY (session_id, epoch, provider_item_id)
    );
    CREATE TABLE journal_item_tombstones (
      session_id TEXT NOT NULL, epoch TEXT NOT NULL, item_id TEXT NOT NULL
    );
    CREATE TABLE journal_provider_activity (
      session_id TEXT NOT NULL, epoch TEXT NOT NULL, fence INTEGER NOT NULL, last_activity_at REAL
    );
    CREATE TABLE journal_removed_turns (
      session_id TEXT NOT NULL, epoch TEXT NOT NULL, turn_id TEXT NOT NULL
    );
    CREATE INDEX journal_items_context_clear ON journal_items (session_id, epoch, sequence)
      WHERE hidden=0 AND context_clear=1;
    CREATE INDEX journal_items_turn_marker ON journal_items (session_id, epoch, sequence, ordinal)
      WHERE hidden=0 AND turn_marker=1;
    CREATE INDEX journal_items_named_turn ON journal_items (session_id, epoch, turn_id);
    CREATE INDEX journal_items_codex_turn ON journal_items (session_id, epoch, codex_thread_id);
    CREATE INDEX journal_items_kind ON journal_items (session_id, epoch, kind, ordinal);
    INSERT INTO journal_items (session_id,epoch,item_id,hidden,owner_fence,execution_owner) VALUES
      ('sess-a', 'epoch-a', 'visible', 0, 9, NULL),
      ('sess-a', 'epoch-a', 'hidden', 1, 7, 4),
      ('sess-b', 'stale', 'retired', 0, 2, NULL),
      ('sess-a', 'epoch-a', 'sub-item-1', 0, 9, NULL);
    UPDATE journal_items SET context_clear=1,sequence=3 WHERE item_id='visible';
    INSERT INTO journal_items (session_id,epoch,item_id,hidden,owner_fence,sequence,ordinal,turn_marker,payload_json,kind,turn_id)
      VALUES ('sess-a','epoch-a','turn',0,11,10,11,1,
        '{"itemId":"turn","sequence":10,"body":{"kind":"turn","state":"running","turnId":"p:space%20here:id"}}',
        'turn','p:space%20here:id');
    INSERT INTO journal_item_aliases VALUES
      ('sess-a', 'epoch-a', 'alias', 'hidden', 1, '{"fixture":true}');
    INSERT INTO journal_item_tombstones VALUES ('sess-a', 'epoch-a', 'gone');
    INSERT INTO journal_provider_activity VALUES ('sess-a', 'epoch-a', 9, 10.5);
    INSERT INTO journal_removed_turns VALUES ('sess-a', 'epoch-a', 'removed-turn');
  `)
  const text = 'fixture α output\n'.repeat(36000)
  const plain = {
    itemId: 'tool-output',
    body: {
      kind: 'tool-call',
      state: 'completed',
      output: {
        head: text,
        byteLength: Buffer.byteLength(text),
        digest: 'fixture-digest',
        truncated: false
      }
    }
  }
  const stored = structuredClone(plain)
  stored.body.output.head = 'preview'
  stored.body.output.stored = { truncated: false }
  const blob = Buffer.concat([
    Buffer.from([1]),
    zstdCompressSync(JSON.stringify(text), {
      params: { [constants.ZSTD_c_compressionLevel]: 3, [constants.ZSTD_c_checksumFlag]: 1 }
    })
  ])
  const insert = db.prepare(
    `INSERT INTO journal_items(rowid,session_id,epoch,item_id,hidden,owner_fence,kind,payload_json,output_blob,wire_version,detail_json)
    VALUES (?, 'sess-a', 'epoch-a', ?, 0, 9, 'tool-call', ?, ?, 1, ?)`
  )
  insert.run(80, 'inline-tool', JSON.stringify(plain), null, null)
  insert.run(81, 'stored-tool', JSON.stringify(stored), blob, null)
  insert.run(82, 'unreadable-tool', JSON.stringify(stored), Buffer.from([2]), null)
  insert.run(83, 'too-large-tool', JSON.stringify(plain), null, 'x'.repeat(512 * 1024))
  insert.run(85, 'malformed-tool', '{not json', Buffer.from([1]), null)
  seedPointItems(db)
  seedPointContinuation(db)
  seedPointInputs(db)
  seedPointConsumers(db)
  seedPointStatus(db)
}

const point = (kind, fields = {}, sessionId = 'sess-a') => ({
  kind: 'point',
  request: { sessionId, operation: { kind, ...fields } }
})

export const POINT_OPERATIONS = [
  ...[80, 81, 82, 83, 84, 85].map((rowid) => ({
    kind: 'database',
    operation: { kind: 'stored-output-prepare-oversized', rowid }
  })),
  ...['sess-a', 'sess-pending', 'missing'].map((sessionId) => ({
    kind: 'import-state',
    sessionId
  })),
  point('running-turn', { root: true }),
  point('running-turn', {}, 'sess-b'),
  point('provider-turn-in-namespace', { namespace: 'space here' }),
  point('provider-turn-in-namespace', { namespace: 'other', sinceFence: 11 }),
  point('provider-turn-in-namespace', { namespace: 'other', sinceFence: 12 }),
  point('metadata'),
  point('metadata', {}, 'sess-b'),
  point('context-floor'),
  point('context-floor', {}, 'sess-b'),
  point('acceptance', { clientMessageId: 'msg-1' }),
  point('acceptance', { clientMessageId: 'absent' }),
  point('restart-progress', { cursor: { epoch: 'epoch-a', sequence: 4 } }),
  point('restart-progress', { cursor: { epoch: 'epoch-a', sequence: 8 } }),
  point('accepted-send-unopened'),
  point('accepted-send-unopened', {}, 'sess-b'),
  point('has-items'),
  point('has-items', {}, 'sess-b'),
  point('has-items', {}, 'sess-pending'),
  point('has-recorded-item', { itemId: 'gone' }),
  point('has-recorded-item', { itemId: 'alias' }),
  point('canonical-item-id', { itemId: 'alias' }),
  point('canonical-item-ids', { itemIds: ['alias', 'visible', 'alias'] }),
  point('saved-item-ids', { itemIds: ['visible', 'hidden', 'visible', 'alias'] }),
  point('presentation-removed', { itemId: 'alias' }),
  point('presentation-removed', { itemId: 'visible' }),
  point('item-provenance', { itemId: 'alias' }),
  point('item-provenance', { itemId: 'visible' }),
  point('item-provenance', { itemId: 'absent' }),
  point('provider-activity', { fence: 9 }),
  point('provider-activity', { fence: 5 }),
  point('latest-stop'),
  point('turn-removed', { turnId: 'removed-turn' }),
  point('turn-removed', { turnId: 'absent' }),
  point('submission', { clientMessageId: 'msg-1' }),
  point('submission', { clientMessageId: 'absent' }),
  ...POINT_ITEM_OPERATIONS,
  ...POINT_CONT_OPERATIONS,
  ...POINT_INPUT_OPERATIONS,
  ...POINT_CONSUMER_OPERATIONS,
  ...POINT_STATUS_OPERATIONS
]
