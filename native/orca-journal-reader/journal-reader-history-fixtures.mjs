import { constants, zstdCompressSync } from 'node:zlib'

const HIST_AUTHORITY = {
  record: { currentFence: 30, ownerObservation: { claimStatus: 'claimed' } },
  child: { fence: 30, heldSends: [] },
  handingOver: [],
  continuingUnadmitted: [],
  finalizing: [],
  handoverCount: 0,
  operationalRevision: 1,
  handle: 'h-hist',
  openedThrough: { epoch: 'epoch-hist', sequence: 9 },
  stop: null
}

export function seedHistoryReads(db) {
  db.exec(`
    CREATE TABLE journal_events (
      session_id TEXT NOT NULL,
      epoch TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      saved_at INTEGER NOT NULL,
      changes_json TEXT NOT NULL,
      PRIMARY KEY(session_id, epoch, sequence)
    );
    CREATE INDEX journal_queue_source_metadata ON journal_queue_cards(
      session_id, epoch, message_id,
      CASE WHEN json_valid(payload_json) THEN octet_length(json_extract(payload_json,'$.body')) END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.queuedAt.sequence') END
    );

    INSERT INTO agent_session_records (session_id, record_json) VALUES (
      'sess-hist',
      '{"schemaVersion":2,"sessionId":"sess-hist","location":{"executionHostId":"local","wslDistro":null,"workspaceId":"ws-1","workspaceKind":"folder"},"provider":"claude","providerHandleChain":[],"accountHome":{"variable":"CLAUDE_CONFIG_DIR","path":"/home/work/.claude"},"createdAt":100,"updatedAt":200,"lease":{"sessionId":"sess-hist","runtimeKind":"native","runtimeFence":30,"handoffStage":null,"provenHandleLinkId":null,"ownerProcess":null,"reservedSpawnToken":null,"leaseDeadlineAt":0,"lastRenewedAt":0,"handoffOperationId":null,"claimKeyId":"test-key","claimStatus":"reserved","unreconciled":false,"deathEvidence":null}}'
    );

    INSERT INTO journal_chat_state (
      session_id, workspace_id, epoch, context_boundary, last_sequence, retained_sequence, queue_revision, last_activity_at, highest_fence
    ) VALUES
    ('sess-hist', 'ws-1', 'epoch-hist', 1, 9, 2, 1, 9000, 30),
    ('sess-gap', 'ws-1', 'epoch-gap', 1, 4, 0, 1, 1000, 1);

    INSERT INTO journal_items (
      session_id, epoch, item_id, owner_fence, sequence, sequence_index, ordinal, revision,
      hidden, root, subagent_row, subagent_group_key, kind, message_role, prompt, turn_id,
      opener_item_id, turn_item_id, turn_scope_kind, turn_marker, lifecycle_state,
      payload_json, placement_json, wire_version, wire_bytes, wire_json, wire_blob, item_owner_json
    ) VALUES
    (
      'sess-hist', 'epoch-hist', 'orca:h-u1', 30, 1, 0, 1, 1,
      0, 1, 0, NULL, 'message', 'user', 1, NULL,
      NULL, NULL, 'thread', 0, NULL,
      '{"itemId":"orca:h-u1","sequence":1,"sequenceIndex":0,"revision":1,"observedAt":1000,"turnScope":{"kind":"thread"},"body":{"kind":"message","role":"user","blocks":[{"type":"text","text":"Launch helper"},{"type":"subagent","id":"sub-1","label":"Helper One","state":"working"}]}}',
      '{"itemId":"orca:h-u1","observedAt":1000,"turnScope":{"kind":"thread"},"body":{"kind":"status","text":"placeholder"}}',
      NULL, NULL, NULL, NULL, '{"botName":"HistBot"}'
    ),
    (
      'sess-hist', 'epoch-hist', 'turn-h1', 30, 2, 0, 2, 1,
      0, 1, 0, NULL, 'turn', NULL, 0, 'th-1',
      'orca:h-u1', NULL, 'thread', 1, 'interrupted',
      '{"itemId":"turn-h1","sequence":2,"sequenceIndex":0,"revision":1,"observedAt":1100,"turnScope":{"kind":"thread"},"body":{"kind":"turn","turnId":"th-1","state":"interrupted","userItemId":"orca:h-u1","startedAt":1100,"completedAt":1200}}',
      NULL, 1, NULL, NULL, NULL, NULL
    ),
    (
      'sess-hist', 'epoch-hist', 'sub-h1', 30, 3, 0, 3, 1,
      0, 0, 1, 'grp-1', 'message', 'assistant', 0, NULL,
      NULL, 'turn-h1', 'turn', 0, NULL,
      '{"itemId":"sub-h1","agentId":"sub-1","sequence":3,"sequenceIndex":0,"revision":1,"observedAt":1300,"turnScope":{"kind":"turn","turnItemId":"turn-h1"},"body":{"kind":"message","role":"assistant","blocks":[{"type":"text","text":"Child step one"}]}}',
      NULL, NULL, NULL, NULL, NULL, NULL
    ),
    (
      'sess-hist', 'epoch-hist', 'orca:stop:h1', 30, 4, 0, 4, 1,
      0, 1, 0, NULL, 'status', NULL, 0, NULL,
      NULL, 'turn-h1', 'turn', 0, NULL,
      '{"itemId":"orca:stop:h1","sequence":4,"sequenceIndex":0,"revision":1,"observedAt":1400,"turnScope":{"kind":"turn","turnItemId":"turn-h1"},"body":{"kind":"status","text":"Wait","failure":{"kind":"cancelUnconfirmed"}}}',
      NULL, NULL, NULL, NULL, NULL, NULL
    ),
    (
      'sess-hist', 'epoch-hist', 'sub-h2', 30, 5, 0, 5, 1,
      0, 0, 1, 'grp-1', 'message', 'assistant', 0, NULL,
      NULL, 'turn-h1', 'turn', 0, NULL,
      '{"itemId":"sub-h2","agentId":"sub-1","sequence":5,"sequenceIndex":0,"revision":1,"observedAt":1500,"turnScope":{"kind":"turn","turnItemId":"turn-h1"},"body":{"kind":"message","role":"assistant","blocks":[{"type":"text","text":"Child step two"}]}}',
      NULL, 1, NULL, NULL, NULL, NULL
    ),
    (
      'sess-hist', 'epoch-hist', 'orca:msg-h1', 30, 6, 0, 6, 1,
      0, 1, 0, NULL, 'message', 'user', 1, NULL,
      NULL, NULL, 'thread', 0, NULL,
      '{"itemId":"orca:msg-h1","sequence":6,"sequenceIndex":0,"revision":1,"observedAt":1600,"turnScope":{"kind":"thread"},"body":{"kind":"message","role":"user","blocks":[{"type":"text","text":"Second prompt"}]}}',
      '{"itemId":"orca:msg-h1","observedAt":1600,"turnScope":{"kind":"thread"},"body":{"kind":"status","text":"placeholder"}}',
      1, NULL, NULL, NULL, NULL
    );

    UPDATE journal_items SET original_stop_note_json='{"kind":"status"}' WHERE item_id='orca:stop:h1';
    INSERT INTO journal_item_subagent_names VALUES ('sess-hist', 'epoch-hist', 'orca:h-u1', 'sub-1', 0, 1, 0, 1);

    INSERT INTO journal_submission_attempts (
      session_id, epoch, message_id, attempt_sequence, attempt_index, current, item_id,
      dispatch_state, ordinal, accepted_sequence, submitted_at, payload_json, facts_json, admission_body_json
    ) VALUES
    (
      'sess-hist', 'epoch-hist', 'msg-h1', 1, 0, 1, 'orca:msg-h1',
      'accepted', 1, 6, 1600,
      '{"clientMessageId":"msg-h1","submittedAt":1600,"dispatchState":"accepted","fence":30,"acceptedSequence":6}',
      '{}', NULL
    ),
    (
      'sess-hist', 'epoch-hist', 'img-src-1', 1, 0, 1, 'orca:img-src-1',
      'rejected', 2, 0, 1700,
      '{"clientMessageId":"img-src-1","submittedAt":1700,"dispatchState":"rejected","resolvedAt":1750,"queuedMessageId":"q-img-1"}',
      '{"admission":{"sourcePlacement":{"itemId":"orca:img-src-1","revision":0,"sequence":7,"observedAt":1700,"turnScope":{"kind":"thread"}}}}',
      '{"kind":"message","role":"user","blocks":[{"type":"text","text":"Retained image send"}]}'
    ),
    (
      'sess-hist', 'epoch-hist', 'img-kept-1', 1, 0, 1, 'orca:img-kept-1',
      'rejected', 3, 0, 1710,
      '{"clientMessageId":"img-kept-1","submittedAt":1710,"dispatchState":"rejected","queuedMessageId":"q-kept-1"}',
      '{}', NULL
    );

    INSERT INTO journal_queue_cards (session_id, epoch, message_id, state, position, payload_json) VALUES
      ('sess-hist', 'epoch-hist', 'q-card-1', 'waiting', 1,
       '{"messageId":"q-card-1","queuedAt":{"epoch":"epoch-hist","sequence":8},"body":{"kind":"message","role":"user","blocks":[{"type":"text","text":"Card body"}]}}');

    INSERT INTO journal_events (session_id, epoch, sequence, saved_at, changes_json) VALUES
      ('sess-hist', 'epoch-hist', 5, 1500, '{"items":[{"itemId":"sub-h2","revision":1,"sequence":5,"sequenceIndex":0}],"submissions":[],"cards":[]}'),
      ('sess-hist', 'epoch-hist', 6, 1600, '{"items":[{"itemId":"orca:msg-h1","revision":1,"sequence":6,"sequenceIndex":0}],"submissions":["msg-h1"],"cards":["q-card-1"]}'),
      ('sess-hist', 'epoch-hist', 7, 1700, '{"items":[{"itemId":"compressed-h1","revision":1,"sequence":7,"sequenceIndex":0}],"submissions":["img-src-1"],"cards":[],"removedItemIds":["gone-item"]}'),
      ('sess-hist', 'epoch-hist', 8, 1800, '{"items":[],"submissions":[],"cards":[]}'),
      ('sess-hist', 'epoch-hist', 9, 1900, '{"items":[],"submissions":[],"cards":[]}'),
      ('sess-gap', 'epoch-gap', 1, 100, '{"items":[],"submissions":[],"cards":[]}'),
      ('sess-gap', 'epoch-gap', 3, 200, '{bad-json');
  `)

  const compressedItem = {
    itemId: 'compressed-h1',
    sequence: 7,
    sequenceIndex: 1,
    revision: 1,
    observedAt: 1720,
    turnScope: { kind: 'thread' },
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: `Long reply ${'a'.repeat(500)}` }]
    }
  }
  const wireStr = JSON.stringify(compressedItem)
  const wireBlob = Buffer.concat([
    Buffer.from([1]),
    zstdCompressSync(Buffer.from(wireStr, 'utf8'), {
      params: { [constants.ZSTD_c_compressionLevel]: 3, [constants.ZSTD_c_checksumFlag]: 1 }
    })
  ])
  const compressedPlacement = JSON.stringify({
    itemId: 'compressed-h1',
    observedAt: 1720,
    turnScope: { kind: 'thread' },
    body: { kind: 'status', text: 'placeholder' }
  })
  db.prepare(
    `INSERT INTO journal_items (
      session_id, epoch, item_id, owner_fence, sequence, sequence_index, ordinal, revision,
      hidden, root, kind, message_role, turn_scope_kind, payload_json, placement_json, wire_version, wire_bytes, wire_blob
    ) VALUES ('sess-hist', 'epoch-hist', 'compressed-h1', 30, 7, 1, 7, 1, 0, 1, 'message', 'assistant', 'thread', ?, ?, -1, ?, ?)`
  ).run(wireStr, compressedPlacement, Buffer.byteLength(wireStr, 'utf8'), wireBlob)
}

const hist = (request, work) => ({
  kind: 'domain-history',
  request: { sessionId: 'sess-hist', ...request },
  ...(work ? { work } : {})
})

export const HISTORY_OPERATIONS = [
  hist(
    { direction: 'hydrate', acceptedUnopened: true },
    {
      unlessAt: {
        cursor: { epoch: 'epoch-hist', sequence: 1 },
        physicalCursor: { epoch: 'epoch-hist', sequence: 1 }
      },
      read: {
        authority: HIST_AUTHORITY,
        operation: { kind: 'state' }
      }
    }
  ),
  hist(
    { direction: 'hydrate' },
    {
      unlessAt: {
        cursor: { epoch: 'epoch-hist', sequence: 9 },
        physicalCursor: { epoch: 'epoch-hist', sequence: 9 }
      },
      read: {
        authority: HIST_AUTHORITY,
        operation: { kind: 'state' }
      }
    }
  ),
  hist({ direction: 'tail', limit: 2, fence: 30 }),
  hist({ direction: 'tail', limit: 2, scope: 'own-agent' }),
  hist({
    direction: 'before',
    cursor: { epoch: 'epoch-hist', sequence: 6 },
    limit: 2
  }),
  hist({
    direction: 'before',
    cursor: { epoch: 'epoch-hist', sequence: 6 },
    fromSequence: 3,
    limit: 10
  }),
  hist({
    direction: 'before',
    cursor: { epoch: 'wrong-epoch', sequence: 5 },
    limit: 5
  }),
  hist({
    direction: 'before',
    cursor: { epoch: 'epoch-hist', sequence: 99 },
    limit: 5
  }),
  hist({
    direction: 'after',
    cursor: { epoch: 'epoch-hist', sequence: 4 },
    limit: 2
  }),
  hist({
    direction: 'after',
    cursor: { epoch: 'epoch-hist', sequence: 7 },
    limit: 10
  }),
  hist({
    direction: 'after',
    cursor: { epoch: 'epoch-hist', sequence: 1 },
    limit: 5
  }),
  {
    kind: 'domain-history',
    request: {
      sessionId: 'sess-gap',
      direction: 'after',
      cursor: { epoch: 'epoch-gap', sequence: 0 },
      limit: 5
    }
  },
  {
    kind: 'domain-history',
    request: {
      sessionId: 'sess-gap',
      direction: 'after',
      cursor: { epoch: 'epoch-gap', sequence: 2 },
      limit: 5
    }
  },
  hist({
    direction: 'tail',
    limit: 5,
    reader: { form: 'bounded', budgetBytes: 4000 }
  }),
  hist({
    direction: 'tail',
    limit: 10,
    reader: {
      form: 'client',
      budgetBytes: 1200,
      queuedImages: {
        ids: [
          ['img-src-1', true],
          ['img-kept-1', false]
        ],
        imageIds: ['q-kept-1'],
        links: [['q-card-1', ['q-card-1']]]
      }
    }
  }),
  hist({
    direction: 'after',
    cursor: { epoch: 'epoch-hist', sequence: 5 },
    limit: 5,
    reader: {
      form: 'client',
      queuedImages: {
        ids: [
          ['img-src-1', true],
          ['img-kept-1', false]
        ],
        imageIds: ['q-kept-1'],
        links: [['q-card-1', ['q-card-1']]]
      }
    }
  }),
  hist({ direction: 'tail', limit: 2, reader: { form: 'client', budgetBytes: 120 } }),
  { kind: 'domain-history', request: { sessionId: 'missing-chat', direction: 'hydrate' } }
]
