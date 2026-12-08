export function seedPointContinuation(db) {
  db.exec(`
    CREATE TABLE journal_outline_cache (
      session_id TEXT NOT NULL, epoch TEXT NOT NULL, source_sequence INTEGER NOT NULL,
      source_revision INTEGER NOT NULL, budget_bytes INTEGER NOT NULL, outline_json TEXT NOT NULL,
      PRIMARY KEY(session_id,epoch)
    ) WITHOUT ROWID;
    CREATE TABLE journal_delivered_prompts (
      session_id TEXT NOT NULL, epoch TEXT NOT NULL, item_id TEXT NOT NULL,
      sequence INTEGER NOT NULL, sequence_index INTEGER NOT NULL, ordinal INTEGER NOT NULL,
      owner_fence INTEGER NOT NULL, PRIMARY KEY(session_id,epoch,item_id)
    ) WITHOUT ROWID;
    CREATE INDEX journal_delivered_prompt_position
      ON journal_delivered_prompts(session_id,epoch,sequence,sequence_index,ordinal);
    CREATE TABLE journal_prompt_backfill (
      session_id TEXT PRIMARY KEY, done INTEGER NOT NULL,
      epoch TEXT, sequence INTEGER, sequence_index INTEGER, ordinal INTEGER, rowid INTEGER
    ) WITHOUT ROWID;
    INSERT INTO journal_prompt_backfill(session_id, done) VALUES ('', 1);

    CREATE INDEX journal_submission_order
      ON journal_submission_attempts(session_id, epoch, submitted_at, ordinal, message_id);
    CREATE INDEX journal_submission_acceptance
      ON journal_submission_attempts(session_id, epoch, accepted_sequence DESC) WHERE dispatch_state='accepted';
    CREATE INDEX journal_items_status_prose
      ON journal_items(session_id,epoch,sequence,sequence_index,ordinal)
      WHERE hidden=0 AND root=1 AND message_role='assistant' AND command_entry=0 AND assistant_prose=1;
    CREATE INDEX journal_items_outline_source
      ON journal_items(session_id, epoch, sequence, sequence_index, ordinal)
      WHERE hidden=0 AND (kind IS NULL OR kind NOT IN ('tool-call','diff')) AND outline_source_json IS NOT NULL;

    UPDATE journal_items SET prompt=1 WHERE item_id IN ('orca:user:msg-1', 'claude-user-2');
    INSERT INTO journal_delivered_prompts
      VALUES ('sess-a', 'epoch-a', 'orca:user:msg-1', 8, 0, 8, 9),
             ('sess-a', 'epoch-a', 'claude-user-2', 12, 0, 13, 9);
    UPDATE journal_items SET assistant_prose=1 WHERE item_id='assist-1';
    UPDATE journal_items
    SET payload_json='{"itemId":"sub-item-1","revision":1,"sequence":8,"body":{"kind":"message","role":"user","blocks":[{"type":"text","text":"Sub item"}]}}'
    WHERE item_id='sub-item-1';

    UPDATE journal_items SET outline_source_json='{
      "item":{"itemId":"orca:user:msg-1","revision":1,"sequence":8,"turnScope":{"kind":"turn","turnItemId":"turn"},"body":{"kind":"message","role":"user","blocks":[]}},
      "message":{"id":"orca:user:msg-1","role":"user","source":"journal","blocks":[{"type":"text","text":"Build the portal"}],"journalPosition":{"sequence":8,"index":0}},
      "preview":{"text":"Build the portal","imageCount":0},
      "reply":null
    }' WHERE item_id='orca:user:msg-1';
    UPDATE journal_items SET outline_source_json='{
      "item":{"itemId":"assist-1","revision":1,"sequence":9,"turnScope":{"kind":"turn","turnItemId":"turn"},"body":{"kind":"message","role":"assistant","blocks":[]}},
      "message":{"id":"assist-1","role":"assistant","source":"journal","blocks":[{"type":"text","text":"Working on it"}],"journalPosition":{"sequence":9,"index":0}},
      "preview":null,
      "reply":"Working on it"
    }' WHERE item_id='assist-1';
    UPDATE journal_items SET outline_source_json='{
      "item":{"itemId":"turn","revision":1,"sequence":10,"body":{"kind":"turn","turnId":"p:space%20here:id","state":"running","userItemId":"orca:user:msg-1"}},
      "message":null,
      "preview":null,
      "reply":null
    }' WHERE item_id='turn';
    UPDATE journal_submission_attempts
    SET outline_json='{"clientMessageId":"msg-sub-2","fence":9,"payloadFingerprint":"fp","dispatchState":"accepted","providerItemId":null,"reason":null,"submittedAt":100,"resolvedAt":101,"submittedSequence":8,"acceptedSequence":12}'
    WHERE session_id='sess-a' AND epoch='epoch-a' AND message_id='msg-sub-2';
    UPDATE journal_submission_attempts
    SET outline_json='{"clientMessageId":"msg-1","fence":9,"payloadFingerprint":"fp","dispatchState":"accepted","providerItemId":null,"reason":null,"submittedAt":90,"resolvedAt":95,"submittedSequence":7,"acceptedSequence":8}'
    WHERE session_id='sess-a' AND epoch='epoch-a' AND message_id='msg-1';
    INSERT INTO journal_outline_cache VALUES
      ('sess-a', 'epoch-a', 12, 4, 4096, '{"sessionId":"sess-a","humanMessagesOnly":true,"cursor":{"epoch":"context-v1:x","sequence":12},"entries":[],"omittedEntries":0}');
    INSERT INTO journal_chat_state (
      session_id, workspace_id, epoch, context_boundary, last_sequence, queue_revision, last_activity_at, highest_fence
    ) VALUES ('sess-big-msg', 'ws-1', 'epoch-big-msg', 1, 2, 1, 1000, 20);
    INSERT INTO journal_items (
      session_id, epoch, item_id, owner_fence, sequence, sequence_index, ordinal, revision,
      hidden, root, kind, message_role, command_entry, prompt, turn_id, opener_item_id,
      turn_item_id, turn_scope_kind, turn_marker, context_clear, lifecycle_state,
      turn_completed_at, subagent_row, live_work, payload_json, assistant_prose
    ) VALUES (
      'sess-big-msg', 'epoch-big-msg', 'big-user-1', 20, 1, 0, 1, 1,
      0, 1, 'message', 'user', 0, 1, NULL, NULL,
      NULL, 'thread', 0, 0, NULL, NULL, 0, 0,
      '{"itemId":"big-user-1","sequence":1,"sequenceIndex":0,"revision":1,"observedAt":1000,"turnScope":{"kind":"thread"},"body":{"kind":"message","role":"user","blocks":[{"type":"text","text":"Summarize the log"}]}}', 0
    ), (
      'sess-big-msg', 'epoch-big-msg', 'big-assist-1', 20, 2, 0, 2, 1,
      0, 1, 'message', 'assistant', 0, 0, NULL, NULL,
      NULL, 'thread', 0, 0, NULL, NULL, 0, 0,
      '{"itemId":"big-assist-1","sequence":2,"sequenceIndex":0,"revision":1,"observedAt":1100,"turnScope":{"kind":"thread"},"body":{"kind":"message","role":"assistant","blocks":[{"type":"text","text":"' || replace(hex(zeroblob(32000)), '00', 'word ') || '"}]}}', 1
    );
  `)
}

const pt = (kind, fields = {}, sessionId = 'sess-a') => ({
  kind: 'point',
  request: { sessionId, operation: { kind, ...fields } }
})

export const POINT_CONT_OPERATIONS = [
  pt('restart-cut'),
  pt(
    'continuation-context',
    { boundary: { beforeFence: 20, excludeSubmission: 'none', maxReplyBytes: 65536 } },
    'sess-big-msg'
  ),
  pt('continuation-context'),
  pt('continuation-context', {
    boundary: { beforeFence: 10, excludeSubmission: 'msg-sub-2', maxReplyBytes: 4096 }
  }),
  pt('continuation-context', {
    boundary: {
      beforeFence: 10,
      excludeSubmission: 'msg-sub-2',
      excludeStatus: true,
      maxReplyBytes: 4096
    }
  }),
  pt('continuation-context', {
    boundary: { beforeFence: 10, excludeSubmission: 'msg-sub-2', checkHistoryOnly: true }
  }),
  pt('continuation-context', {
    boundary: { beforeFence: 10, excludeSubmission: 'msg-sub-2', checkConsumedAtOrAfterFence: 9 }
  }),
  pt('continuation-excerpts', {
    epoch: 'epoch-a',
    parts: [{ itemId: 'stored-tool', revision: 1, field: 'output' }]
  }),
  pt('continuation-excerpts', {
    epoch: 'context-v1:333291691fdb2703b305a538a430f1f2bc08f338243caef651d41a2bdedb06fa',
    parts: [{ itemId: 'stored-tool', revision: 1, field: 'output' }]
  }),
  pt('continuation-spill', {
    spill: { itemId: 'absent', revision: 1, field: 'output', path: '/tmp/orca-unused-spill' }
  }),
  pt('conversation-outline', { budgetBytes: 4096 }),
  pt('conversation-outline', { budgetBytes: 65536 })
]
