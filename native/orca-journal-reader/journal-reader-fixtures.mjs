import { seedForkReads } from './journal-reader-fork-fixtures.mjs'
import { HISTORY_OPERATIONS, seedHistoryReads } from './journal-reader-history-fixtures.mjs'
import { POINT_OPERATIONS, seedPointReads } from './journal-reader-point-fixtures.mjs'
import { DatabaseSync } from 'node:sqlite'

export function seedFixtureDb(path) {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE agent_session_records (
      session_id TEXT PRIMARY KEY,
      record_json TEXT NOT NULL
    );
    CREATE TABLE agent_session_operations (operation_key TEXT PRIMARY KEY, row_json TEXT);
    CREATE TABLE agent_session_retired_claim_keys (key_id TEXT PRIMARY KEY, retired_at INTEGER);
    CREATE TABLE agent_session_tabs (tab_id TEXT, session_id TEXT, position INTEGER);
    INSERT INTO agent_session_records VALUES
      (
        'sess-a',
        '{"schemaVersion":2,"sessionId":"sess-a","location":{"executionHostId":"local","wslDistro":null,"workspaceId":"ws-1","workspaceKind":"folder"},"provider":"claude","providerHandleChain":[],"accountHome":{"variable":"CLAUDE_CONFIG_DIR","path":"/home/work/.claude"},"createdAt":100,"updatedAt":200,"lease":{"sessionId":"sess-a","runtimeKind":"native","runtimeFence":1,"handoffStage":null,"provenHandleLinkId":null,"ownerProcess":null,"reservedSpawnToken":null,"leaseDeadlineAt":0,"lastRenewedAt":0,"handoffOperationId":null,"claimKeyId":"test-key","claimStatus":"live","unreconciled":false,"deathEvidence":null}}'
      ),
      ('sess-bad', '{not-json'),
      ('sess-json-array', '["fixture"]'),
      ('sess-pretty-json', '{' || char(10) || '"schemaVersion":99}');
    INSERT INTO agent_session_operations VALUES ('invalid', '{}');
    INSERT INTO agent_session_retired_claim_keys VALUES ('retired-key', 17), ('invalid', -1);
    INSERT INTO agent_session_tabs VALUES ('agent:fixture', 'sess-a', 1);
    CREATE TABLE agent_session_store_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE agent_session_command_receipts (
      operation_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      caller_key TEXT NOT NULL,
      method TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      status TEXT NOT NULL,
      result_json TEXT,
      rejection_json TEXT,
      accepted_at INTEGER NOT NULL,
      PRIMARY KEY(operation_id, caller_key)
    );
    CREATE TABLE agent_session_attachment_claims (
      upload_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      claimed_at INTEGER NOT NULL,
      PRIMARY KEY(upload_id, session_id)
    );
    CREATE TABLE agent_session_attachment_sweeps (
      upload_id TEXT NOT NULL PRIMARY KEY,
      started_at INTEGER NOT NULL
    );
    CREATE TABLE journal_chat_state (
      session_id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      epoch TEXT
    );
    CREATE TABLE journal_retire_pending (
      session_id TEXT PRIMARY KEY,
      generation INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE TABLE journal_submission_attempts (
      session_id TEXT NOT NULL,
      epoch TEXT NOT NULL,
      message_id TEXT NOT NULL,
      attempt_sequence INTEGER NOT NULL,
      attempt_index INTEGER NOT NULL,
      current INTEGER NOT NULL,
      item_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      provider_item_id TEXT GENERATED ALWAYS AS (
        CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.providerItemId') END
      ) VIRTUAL,
      PRIMARY KEY(session_id, epoch, message_id, attempt_sequence, attempt_index)
    );
    CREATE UNIQUE INDEX journal_submission_item
      ON journal_submission_attempts(session_id, epoch, item_id) WHERE current=1;
    CREATE TABLE journal_queue_cards (
      session_id TEXT NOT NULL,
      epoch TEXT NOT NULL,
      message_id TEXT NOT NULL,
      PRIMARY KEY(session_id, epoch, message_id)
    );
    CREATE TABLE journal_connector_replies (
      account TEXT NOT NULL,
      delivery_id TEXT NOT NULL,
      source TEXT NOT NULL,
      external_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      epoch TEXT NOT NULL,
      message_id TEXT NOT NULL,
      queued INTEGER NOT NULL,
      outcome TEXT,
      answer_delivery_id TEXT,
      turn_item_id TEXT,
      prose TEXT,
      failure_json TEXT,
      links_json TEXT,
      filled_at INTEGER,
      sent_at INTEGER,
      took_ms INTEGER,
      turn_started_at INTEGER,
      cut_turn_id TEXT,
      cut_kind TEXT,
      claim_message_id TEXT,
      quiet_rule TEXT,
      tools_ran INTEGER,
      empty_retried INTEGER,
      PRIMARY KEY(account, delivery_id)
    ) WITHOUT ROWID;
    CREATE TABLE journal_rewind_checkpoints (
      session_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      checkpoint_ref TEXT NOT NULL,
      cwd TEXT NOT NULL,
      wsl_distro TEXT,
      git_common_dir TEXT,
      status TEXT NOT NULL,
      captured_at INTEGER NOT NULL,
      PRIMARY KEY(session_id, item_id)
    ) WITHOUT ROWID;
    CREATE TABLE pr_chat_actions (
      chat_id TEXT NOT NULL,
      anchor_item_id TEXT NOT NULL,
      anchor_revision INTEGER NOT NULL,
      forge_host TEXT NOT NULL,
      owner TEXT NOT NULL,
      repo TEXT NOT NULL,
      number INTEGER NOT NULL,
      kind TEXT NOT NULL,
      head_sha TEXT,
      observed_at INTEGER NOT NULL,
      PRIMARY KEY (chat_id, anchor_item_id, forge_host, owner, repo, number, kind)
    );
    CREATE TABLE pr_check_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pr_key TEXT NOT NULL,
      head_sha TEXT NOT NULL,
      occurrence INTEGER NOT NULL,
      verdict TEXT NOT NULL,
      completed_at INTEGER NOT NULL,
      observed_at INTEGER NOT NULL,
      is_current_head INTEGER NOT NULL,
      UNIQUE (pr_key, head_sha, occurrence)
    );
    CREATE TABLE pr_event_deliveries (
      chat_id TEXT NOT NULL,
      event_id INTEGER NOT NULL,
      state TEXT NOT NULL,
      item_id TEXT,
      PRIMARY KEY (chat_id, event_id)
    );
    CREATE TABLE pr_pending_heads (
      pr_key TEXT NOT NULL,
      head_sha TEXT NOT NULL,
      first_seen_at INTEGER NOT NULL,
      moved_at INTEGER,
      expires_at INTEGER,
      PRIMARY KEY (pr_key, head_sha)
    );
    CREATE TABLE pr_pending_actions (
      chat_id TEXT NOT NULL,
      anchor_item_id TEXT NOT NULL,
      anchor_revision INTEGER NOT NULL,
      evidence_json TEXT NOT NULL,
      finished_at INTEGER NOT NULL,
      resolve_deadline_at INTEGER NOT NULL,
      verify_deadline_at INTEGER NOT NULL,
      next_attempt_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL,
      PRIMARY KEY (chat_id, anchor_item_id)
    );
  `)

  seedPointReads(db)
  seedHistoryReads(db)
  seedForkReads(db)
  db.prepare('INSERT INTO journal_chat_state (session_id,workspace_id,epoch) VALUES (?, ?, ?)').run(
    'sess-a',
    'ws-1',
    'epoch-a'
  )
  db.prepare('INSERT INTO journal_chat_state (session_id,workspace_id,epoch) VALUES (?, ?, ?)').run(
    'sess-b',
    'ws-1',
    'epoch-b'
  )
  db.prepare('INSERT INTO journal_chat_state (session_id,workspace_id,epoch) VALUES (?, ?, ?)').run(
    'sess-pending',
    'ws-1',
    null
  )
  db.prepare('INSERT INTO journal_chat_state (session_id,workspace_id,epoch) VALUES (?, ?, ?)').run(
    'sess-failed-copy',
    'ws-1',
    'epoch-fc'
  )

  for (const [k, v] of [
    ['journal.legacy-copy-source:sess-failed-copy', 'sess-orig'],
    [
      'journal.legacy-failed:sess-failed-copy',
      JSON.stringify({ revision: 'r1', error: 'copy failed' })
    ],
    ['journal.legacy-compare:sess-a', 'rev-1'],
    ['journal.legacy-compare:sess-b', 'rev-2'],
    ['journal.legacy-source-copy.v1', 'receipt-json'],
    ['journal.legacy-revisions-kept.v1', '1'],
    ['journal.forgotten-chat:sess-forgotten-1', '1'],
    ['journal.forgotten-chat:sess-forgotten-2', '1'],
    [
      'chat.deleted:chat-1',
      JSON.stringify({
        chatId: 'chat-1',
        sessionIds: ['sess-del-1'],
        conversations: [{ provider: 'claude', providerSessionId: 'p-1' }]
      })
    ],
    ['chat.deleted:bad', '{broken-json'],
    ['session_tabs_recorded', '1'],
    ['background_sessions', '["sess-b"]'],
    ['background_sessions_backfilled', '1']
  ]) {
    db.prepare('INSERT INTO agent_session_store_meta VALUES (?, ?)').run(k, v)
  }

  db.prepare('INSERT INTO journal_retire_pending VALUES (?, ?)').run('sess-a', 3)
  db.prepare('INSERT INTO journal_retire_pending VALUES (?, ?)').run('sess-gone', 7)

  db.prepare('INSERT INTO agent_session_attachment_claims VALUES (?, ?, ?)').run(
    'up-1',
    'sess-a',
    100
  )
  db.prepare('INSERT INTO agent_session_attachment_claims VALUES (?, ?, ?)').run(
    'up-1',
    'sess-b',
    101
  )
  db.prepare('INSERT INTO agent_session_attachment_claims VALUES (?, ?, ?)').run(
    'up-2',
    'sess-a',
    102
  )
  db.prepare('INSERT INTO agent_session_attachment_sweeps VALUES (?, ?)').run('up-sweep-1', 200)
  db.prepare('INSERT INTO agent_session_attachment_sweeps VALUES (?, ?)').run('up-sweep-2', 201)

  db.prepare(
    'INSERT INTO journal_submission_attempts (session_id, epoch, message_id, attempt_sequence, attempt_index, current, item_id, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    'sess-a',
    'epoch-a',
    'msg-1',
    1,
    0,
    1,
    'sub-item-1',
    JSON.stringify({ providerItemId: 'prov-item-1' })
  )
  db.prepare('INSERT INTO journal_queue_cards (session_id,epoch,message_id) VALUES (?, ?, ?)').run(
    'sess-b',
    'epoch-b',
    'msg-1'
  )

  db.prepare('INSERT INTO agent_session_command_receipts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'op-accepted',
    'sess-a',
    'caller-1',
    'send',
    'fp-1',
    'accepted',
    JSON.stringify({ kind: 'journal-row', epoch: 'epoch-a', sequence: 4 }),
    null,
    1000
  )
  db.prepare('INSERT INTO agent_session_command_receipts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'op-rejected',
    'sess-a',
    'caller-1',
    'send',
    'fp-2',
    'rejected',
    null,
    JSON.stringify({
      reference: { code: 'agent_session_conflict', details: { reason: 'chatStarting' } },
      message: 'starting'
    }),
    1001
  )
  db.prepare('INSERT INTO agent_session_command_receipts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'op-bad',
    'sess-a',
    'caller-1',
    'send',
    'fp-3',
    'accepted',
    '{"kind":"unknown"}',
    null,
    1002
  )

  const longProse = 'a'.repeat(33_000)
  db.prepare(
    'INSERT INTO journal_connector_replies VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    'acct-1',
    'del-1',
    'slack',
    'ext-1',
    'sess-a',
    'epoch-a',
    'msg-1',
    0,
    'answered',
    'ans-1',
    'turn-1',
    longProse,
    null,
    JSON.stringify([{ url: 'https://example.com', label: 'link' }]),
    2000,
    null,
    450,
    1500,
    'cut-t1',
    'restart',
    'claim-1',
    'trailing',
    0,
    1
  )
  db.prepare(
    'INSERT INTO journal_connector_replies VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    'acct-1',
    'del-2',
    'slack',
    'ext-2',
    'sess-a',
    'epoch-a',
    'msg-2',
    1,
    null,
    null,
    null,
    null,
    JSON.stringify({ code: 'rate_limit', message: 'wait' }),
    null,
    null,
    null,
    null,
    null,
    'cut-t2',
    'usage_limit',
    null,
    null,
    null,
    0
  )

  db.prepare('INSERT INTO journal_rewind_checkpoints VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    'sess-a',
    'sub-item-1',
    'refs/orca/cp-1',
    '/repo',
    null,
    '/repo/.git',
    'ready',
    500
  )
  db.prepare('INSERT INTO journal_rewind_checkpoints VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    'sess-a',
    'cp-del',
    'refs/orca/cp-2',
    '/repo',
    'Ubuntu',
    null,
    'deleting',
    400
  )
  db.prepare('INSERT INTO journal_rewind_checkpoints VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    'sess-a',
    'cp-old',
    'refs/orca/cp-3',
    '/repo',
    null,
    null,
    'ready',
    300
  )

  db.prepare('INSERT INTO pr_chat_actions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'sess-a',
    'item-1',
    1,
    'github.com',
    'stablyai',
    'orca',
    42,
    'opened',
    'sha-1',
    100
  )
  db.prepare('INSERT INTO pr_check_events VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    1,
    'github.com/stablyai/orca#42',
    'sha-1',
    1,
    'failure',
    200,
    210,
    1
  )
  db.prepare('INSERT INTO pr_event_deliveries VALUES (?, ?, ?, ?)').run(
    'sess-a',
    1,
    'pending',
    null
  )
  db.prepare('INSERT INTO pr_pending_heads VALUES (?, ?, ?, ?, ?)').run(
    'github.com/stablyai/orca#42',
    'sha-1',
    100,
    null,
    null
  )
  db.prepare('INSERT INTO pr_pending_actions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'sess-a',
    'item-1',
    1,
    JSON.stringify([{ kind: 'opened', target: { owner: 'stablyai', repo: 'orca', number: 42 } }]),
    100,
    1000,
    2000,
    500,
    0
  )
  db.close()
}

export const OPERATIONS = [
  { kind: 'database', operation: { kind: 'records' } },
  { kind: 'database', operation: { kind: 'records', unreconciled: true } },
  ...POINT_OPERATIONS,
  { kind: 'database', operation: { kind: 'epoch', sessionId: 'sess-a' } },
  { kind: 'database', operation: { kind: 'epoch', sessionId: 'sess-pending' } },
  { kind: 'database', operation: { kind: 'epoch', sessionId: 'missing' } },
  { kind: 'database', operation: { kind: 'sessions', after: null } },
  { kind: 'database', operation: { kind: 'sessions', after: 'sess-a' } },
  { kind: 'database', operation: { kind: 'chat-exists', sessionId: 'sess-a' } },
  { kind: 'database', operation: { kind: 'chat-exists', sessionId: 'missing' } },
  { kind: 'database', operation: { kind: 'chat-copy-state', sessionId: 'sess-a' } },
  { kind: 'database', operation: { kind: 'chat-copy-state', sessionId: 'sess-pending' } },
  { kind: 'database', operation: { kind: 'chat-copy-state', sessionId: 'missing' } },
  { kind: 'database', operation: { kind: 'message-chats', messageId: 'msg-1' } },
  { kind: 'database', operation: { kind: 'retired-heads', after: null, through: null } },
  { kind: 'database', operation: { kind: 'retired-heads', after: 'sess-a', through: 'sess-gone' } },
  { kind: 'database', operation: { kind: 'attachment-claims', after: 0 } },
  { kind: 'database', operation: { kind: 'attachment-sessions', uploadId: 'up-1' } },
  { kind: 'database', operation: { kind: 'attachment-sweeps', after: null } },
  { kind: 'database', operation: { kind: 'attachment-sweeps', after: 'up-sweep-1' } },
  { kind: 'database', operation: { kind: 'legacy-compares', after: null } },
  { kind: 'database', operation: { kind: 'legacy-compares', after: 'sess-a' } },
  { kind: 'database', operation: { kind: 'legacy-absorbed' } },
  { kind: 'database', operation: { kind: 'forgotten-chats', after: null } },
  { kind: 'database', operation: { kind: 'forgotten-chats', after: 'sess-forgotten-1' } },
  { kind: 'database', operation: { kind: 'deleted-chats' } },
  { kind: 'database', operation: { kind: 'connector-replies' } },
  { kind: 'database', operation: { kind: 'connector-replies', sessionId: 'sess-a' } },
  {
    kind: 'database',
    operation: { kind: 'connector-replies-owed', account: 'acct-1', after: null, limit: 10 }
  },
  {
    kind: 'database',
    operation: {
      kind: 'connector-reply-unsent',
      sessionId: 'sess-a',
      conversation: { source: 'slack', externalId: 'ext-2' },
      turnStartedAt: 1500
    }
  },
  {
    kind: 'database',
    operation: {
      kind: 'receipt',
      scope: { kind: 'caller', callerKey: 'caller-1' },
      operationId: 'op-accepted'
    }
  },
  {
    kind: 'database',
    operation: { kind: 'receipt', scope: { kind: 'global' }, operationId: 'op-rejected' }
  },
  {
    kind: 'database',
    operation: { kind: 'receipt', scope: { kind: 'global' }, operationId: 'op-bad' }
  },
  {
    kind: 'database',
    operation: { kind: 'receipt', scope: { kind: 'global' }, operationId: 'op-missing' }
  },
  {
    kind: 'database',
    operation: { kind: 'pr-watch', operation: { kind: 'due', now: 1000, limit: 10, running: [] } }
  },
  {
    kind: 'database',
    operation: {
      kind: 'pr-watch',
      operation: { kind: 'due', now: 1000, limit: 10, running: ['sess-a\0item-1'] }
    }
  },
  { kind: 'database', operation: { kind: 'pr-watch', operation: { kind: 'next', after: 100 } } },
  {
    kind: 'database',
    operation: {
      kind: 'pr-watch',
      operation: { kind: 'heads', prKey: 'github.com/stablyai/orca#42' }
    }
  },
  {
    kind: 'database',
    operation: { kind: 'pr-watch', operation: { kind: 'oldest-delivery', chatId: 'sess-a' } }
  },
  {
    kind: 'database',
    operation: { kind: 'pr-watch', operation: { kind: 'has-delivery', chatId: 'sess-a' } }
  },
  { kind: 'database', operation: { kind: 'pr-watch', operation: { kind: 'owed-chats' } } },
  {
    kind: 'database',
    operation: { kind: 'usage-limit-chats', sessionIds: ['sess-ul', 'sess-a', 'absent'] }
  },
  { kind: 'database', operation: { kind: 'usage-limit-chats', sessionIds: [] } },
  { kind: 'database', operation: { kind: 'pr-watch', operation: { kind: 'watch-chats' } } },
  {
    kind: 'database',
    operation: {
      kind: 'rewind-checkpoints',
      operation: { kind: 'lookup', sessionId: 'sess-a', itemId: 'prov-item-1' }
    }
  },
  {
    kind: 'database',
    operation: {
      kind: 'rewind-checkpoints',
      operation: { kind: 'latest-ready', sessionId: 'sess-a', cwd: '/repo', wslDistro: null }
    }
  },
  {
    kind: 'database',
    operation: {
      kind: 'rewind-checkpoints',
      operation: { kind: 'list-session', sessionId: 'sess-a' }
    }
  },
  {
    kind: 'database',
    operation: {
      kind: 'rewind-checkpoints',
      operation: { kind: 'count-session', sessionId: 'sess-a' }
    }
  },
  {
    kind: 'database',
    operation: { kind: 'rewind-checkpoints', operation: { kind: 'list-deleting', limit: 10 } }
  },
  {
    kind: 'database',
    operation: {
      kind: 'rewind-checkpoints',
      operation: { kind: 'filter-deleting', sessionId: 'sess-a', itemIds: ['sub-item-1', 'cp-del'] }
    }
  },
  {
    kind: 'database',
    operation: {
      kind: 'rewind-checkpoints',
      operation: {
        kind: 'select-for-prune',
        sessionId: 'sess-a',
        itemIds: ['prov-item-1', 'cp-old']
      }
    }
  },
  {
    kind: 'database',
    operation: {
      kind: 'rewind-checkpoints',
      operation: { kind: 'list-excess', sessionId: 'sess-a', maxReady: 1, maxTotal: 2 }
    }
  },
  ...HISTORY_OPERATIONS
]
