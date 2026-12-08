export function seedPointItems(db) {
  db.exec(`
    ALTER TABLE journal_chat_state ADD COLUMN submissions_revision INTEGER NOT NULL DEFAULT 4;
    ALTER TABLE journal_chat_state ADD COLUMN derived_turn_item_id TEXT;
    ALTER TABLE journal_chat_state ADD COLUMN accepted_handover_sequence INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_chat_state ADD COLUMN queue_manual_stop_json TEXT;
    ALTER TABLE journal_chat_state ADD COLUMN queue_resumed_sequence INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_chat_state ADD COLUMN queue_reopened_sequence INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_chat_state ADD COLUMN queue_clear_sequence INTEGER;
    ALTER TABLE journal_chat_state ADD COLUMN queue_clear_operation_id TEXT;
    ALTER TABLE journal_chat_state ADD COLUMN queue_clear_lifted INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_chat_state ADD COLUMN queue_failure_boundary INTEGER NOT NULL DEFAULT 0;

    ALTER TABLE journal_items ADD COLUMN sequence_index INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_items ADD COLUMN subagent_row INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_items ADD COLUMN subagent_group_key TEXT;
    ALTER TABLE journal_items ADD COLUMN turn_item_id TEXT;
    ALTER TABLE journal_items ADD COLUMN queue_command_turn INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_items ADD COLUMN queue_failed_outcome INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_items ADD COLUMN queue_failed_at INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_items ADD COLUMN queue_failure_witnessed_through INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_items ADD COLUMN queue_failure_report_turn_item_id TEXT;
    ALTER TABLE journal_items ADD COLUMN message_role TEXT;
    ALTER TABLE journal_items ADD COLUMN provider_turn_id TEXT;
    ALTER TABLE journal_items ADD COLUMN legacy_provider_item_key TEXT;
    ALTER TABLE journal_items ADD COLUMN goal_transition INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_items ADD COLUMN producer_agent_id TEXT;
    ALTER TABLE journal_items ADD COLUMN producer_parent_ref TEXT;
    ALTER TABLE journal_items ADD COLUMN producer_attempt INTEGER;
    ALTER TABLE journal_items ADD COLUMN prompt INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_items ADD COLUMN signed_out INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_items ADD COLUMN live_work INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_items ADD COLUMN context_window INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_items ADD COLUMN unverified_end INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_items ADD COLUMN turn_completed_at REAL;
    ALTER TABLE journal_items ADD COLUMN command_entry INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_items ADD COLUMN assistant_prose INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_items ADD COLUMN outline_source_json TEXT;
    ALTER TABLE journal_items ADD COLUMN original_stop_note_json TEXT;
    ALTER TABLE journal_items ADD COLUMN placement_json TEXT;
    ALTER TABLE journal_items ADD COLUMN item_owner_json TEXT;

    ALTER TABLE journal_submission_attempts ADD COLUMN submitted_at INTEGER NOT NULL DEFAULT 100;
    ALTER TABLE journal_submission_attempts ADD COLUMN submitted_sequence INTEGER;
    ALTER TABLE journal_submission_attempts ADD COLUMN request_failure INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_submission_attempts ADD COLUMN steer_turn_item_id TEXT;
    ALTER TABLE journal_submission_attempts ADD COLUMN stopped_history INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_submission_attempts ADD COLUMN covers_stopped_history INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_submission_attempts ADD COLUMN fingerprint TEXT NOT NULL DEFAULT 'fp';
    ALTER TABLE journal_submission_attempts ADD COLUMN codex_turn_id TEXT;
    ALTER TABLE journal_submission_attempts ADD COLUMN queued INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_submission_attempts ADD COLUMN dispatch_fence INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_submission_attempts ADD COLUMN signed_out INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_submission_attempts ADD COLUMN recovered INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_submission_attempts ADD COLUMN candidate INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_submission_attempts ADD COLUMN admitted_personal INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_submission_attempts ADD COLUMN echo_observed INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE journal_submission_attempts ADD COLUMN admission_body_json TEXT;
    ALTER TABLE journal_submission_attempts ADD COLUMN admission_family_id TEXT;
    ALTER TABLE journal_submission_attempts ADD COLUMN handover_fence INTEGER;
    ALTER TABLE journal_submission_attempts ADD COLUMN facts_json TEXT NOT NULL DEFAULT '{}';
    ALTER TABLE journal_submission_attempts ADD COLUMN outline_json TEXT;

    ALTER TABLE journal_queue_cards ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE journal_queue_cards ADD COLUMN position REAL NOT NULL DEFAULT 1;
    ALTER TABLE journal_queue_cards ADD COLUMN command_turn_item_id TEXT;
    ALTER TABLE journal_queue_cards ADD COLUMN payload_json TEXT NOT NULL DEFAULT '{}';
    ALTER TABLE journal_queue_cards ADD COLUMN item_owner_json TEXT;

    CREATE TABLE journal_item_subagent_names (
      session_id TEXT NOT NULL, epoch TEXT NOT NULL, subagent_id TEXT NOT NULL,
      item_id TEXT NOT NULL, sequence INTEGER NOT NULL, sequence_index INTEGER NOT NULL,
      ordinal INTEGER NOT NULL, hidden INTEGER NOT NULL,
      PRIMARY KEY(session_id, epoch, subagent_id, item_id)
    ) WITHOUT ROWID;
    CREATE TABLE journal_text_tail (
      session_id TEXT NOT NULL, epoch TEXT NOT NULL, item_id TEXT NOT NULL,
      seq INTEGER NOT NULL, text TEXT NOT NULL, saved_chars INTEGER NOT NULL,
      folded_chars INTEGER NOT NULL, saved_hash TEXT NOT NULL, skeleton TEXT NOT NULL,
      turn_item_id TEXT,
      PRIMARY KEY(session_id, epoch, item_id, seq)
    ) WITHOUT ROWID;

    CREATE INDEX journal_items_unsettled ON journal_items(session_id,epoch,ordinal,item_id)
      WHERE hidden=0 AND (lifecycle_state IN ('running','pending') OR live_work=1);
    CREATE INDEX journal_items_user_message ON journal_items(session_id, epoch, ordinal)
      WHERE hidden=0 AND kind='message' AND message_role='user';
    CREATE INDEX journal_items_goal_transition ON journal_items(session_id, epoch, sequence, ordinal)
      WHERE hidden=0 AND goal_transition=1;
    CREATE INDEX journal_items_producer_parent ON journal_items(session_id, epoch, producer_parent_ref, ordinal, producer_agent_id)
      WHERE hidden=0 AND producer_parent_ref IS NOT NULL;
    CREATE INDEX journal_items_producer_attempt ON journal_items(session_id, epoch, producer_agent_id, producer_attempt)
      WHERE hidden=0 AND producer_agent_id IS NOT NULL;
    CREATE INDEX journal_items_stop_turn ON journal_items(session_id, epoch, turn_item_id)
      WHERE hidden=0 AND turn_item_id IS NOT NULL;
    CREATE INDEX journal_items_root_position ON journal_items(session_id, epoch, sequence, sequence_index, ordinal)
      WHERE hidden=0 AND root=1;
    CREATE INDEX journal_items_visible_position ON journal_items(session_id, epoch, sequence, sequence_index, ordinal)
      WHERE hidden=0;
    CREATE INDEX journal_items_original_stop_note ON journal_items(session_id,epoch,ordinal)
      WHERE hidden=0 AND original_stop_note_json IS NOT NULL;
    CREATE INDEX journal_items_provider_turn ON journal_items(session_id,epoch,provider_turn_id,sequence,sequence_index,ordinal)
      WHERE provider_turn_id IS NOT NULL;
    CREATE INDEX journal_submission_answered_turn ON journal_submission_attempts(session_id, epoch, (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.answeredInTurn.turnItemId') END)) WHERE current=1;
    CREATE INDEX journal_submission_queued_card ON journal_submission_attempts(session_id, epoch, (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.queuedMessageId') END)) WHERE current=1;
    CREATE INDEX journal_items_ordinal ON journal_items(session_id,epoch,ordinal);
    CREATE INDEX journal_items_opener ON journal_items(session_id, epoch, opener_item_id, ordinal)
      WHERE hidden=0 AND opener_item_id IS NOT NULL;

    INSERT INTO journal_items (
      session_id, epoch, item_id, hidden, owner_fence, sequence, sequence_index, ordinal,
      kind, message_role, turn_id, opener_item_id, turn_item_id, lifecycle_state, prompt,
      goal_transition, turn_scope_kind, turn_marker, payload_json, placement_json,
      original_stop_note_json, detail_json
    ) VALUES (
      'sess-a', 'epoch-a', 'orca:user:msg-1', 0, 9, 8, 0, 8,
      'message', 'user', NULL, NULL, 'turn', NULL, 1,
      0, 'turn', 0,
      '{"itemId":"orca:user:msg-1","revision":1,"sequence":8,"turnScope":{"kind":"turn","turnItemId":"turn"},"body":{"kind":"message","role":"user","blocks":[{"type":"text","text":"Build the portal"}],"origin":"human"}}',
      '{"itemId":"orca:user:msg-1","turnScope":{"kind":"turn","turnItemId":"turn"}}',
      NULL, NULL
    ), (
      'sess-a', 'epoch-a', 'assist-1', 0, 9, 9, 0, 9,
      'message', 'assistant', NULL, 'orca:user:msg-1', 'turn', NULL, 0,
      0, 'turn', 0,
      '{"itemId":"assist-1","revision":1,"sequence":9,"turnScope":{"kind":"turn","turnItemId":"turn"},"body":{"kind":"message","role":"assistant","blocks":[{"type":"text","text":"Working on it"}]}}',
      '{"itemId":"assist-1","turnScope":{"kind":"turn","turnItemId":"turn"}}',
      '{"kind":"orcaStop","reason":"user"}', NULL
    ), (
      'sess-a', 'epoch-a', 'goal-1', 0, 9, 11, 0, 12,
      'status', NULL, NULL, NULL, NULL, 'completed', 0,
      1, NULL, 0,
      '{"itemId":"goal-1","revision":1,"sequence":11,"body":{"kind":"status","status":"thread-goal","goal":"Ship Rust reader","source":"agent"}}',
      NULL, NULL, NULL
    ), (
      'sess-a', 'epoch-a', 'claude-user-2', 0, 9, 12, 0, 13,
      'message', 'user', NULL, NULL, NULL, NULL, 1,
      0, 'root', 0,
      '{"itemId":"claude-user-2","revision":1,"sequence":12,"body":{"kind":"message","role":"user","blocks":[{"type":"text","text":"Next prompt"}]}}',
      '{"itemId":"claude-user-2","turnScope":{"kind":"root"}}', NULL, NULL
    ), (
      'sess-a', 'epoch-a', 'detail-tool', 0, 9, 13, 0, 15,
      'tool-call', NULL, NULL, NULL, 'turn', 'completed', 0,
      0, 'turn', 0,
      '{"itemId":"detail-tool","revision":1,"sequence":13,"body":{"kind":"tool-call","state":"completed","output":{"head":"ok","byteLength":2,"digest":"d","truncated":false}}}',
      NULL, NULL, '{"kind":"tool-call","detail":"extra"}'
    ), (
      'sess-a', 'epoch-a', 'orca:claude-background-task%3Atask-1%232', 0, 9, 14, 0, 16,
      'message', 'assistant', NULL, NULL, NULL, NULL, 1,
      0, 'root', 0,
      '{"itemId":"orca:claude-background-task%3Atask-1%232","revision":1,"sequence":14,"body":{"kind":"message","role":"assistant","blocks":[{"type":"background-task","taskId":"task-1","parentToolUseId":"toolu-1"}]}}',
      '{"itemId":"orca:claude-background-task%3Atask-1%232","producerKind":"agent","turnScope":{"kind":"root"}}', NULL, NULL
    );

    UPDATE journal_items
    SET turn_id='p:space%20here:id',
        provider_turn_id='prov-turn-1',
        payload_json='{"itemId":"turn","revision":1,"sequence":10,"body":{"kind":"turn","state":"running","turnId":"p:space%20here:id","userItemId":"orca:user:msg-1","contextUsage":{"inputTokens":10,"outputTokens":20}}}'
    WHERE session_id='sess-a' AND epoch='epoch-a' AND item_id='turn';

    INSERT INTO journal_submission_attempts (
      session_id, epoch, message_id, attempt_sequence, attempt_index, current, item_id,
      ordinal, dispatch_state, accepted_sequence, admission_family_id, admission_body_json, payload_json
    ) VALUES (
      'sess-a', 'epoch-a', 'msg-sub-2', 1, 0, 1, 'orca:user:msg-sub-2',
      14, 'accepted', 12, 'fam-2',
      '{"kind":"message","role":"user","blocks":[{"type":"text","text":"Family body"}]}',
      '{"clientMessageId":"msg-sub-2","queuedMessageId":"q-2","answeredInTurn":{"turnItemId":"turn"}}'
    );
  `)
}

const pt = (kind, fields = {}, sessionId = 'sess-a') => ({
  kind: 'point',
  request: { sessionId, operation: { kind, ...fields } }
})

export const POINT_ITEM_OPERATIONS = [
  pt('item', { itemId: 'orca:user:msg-1' }),
  pt('item', { itemId: 'stored-tool' }),
  pt('item-detail', { itemId: 'stored-tool' }),
  pt('item-detail', { itemId: 'detail-tool' }),
  pt('submission-body', { clientMessageId: 'msg-sub-2' }),
  pt('submission-body', { clientMessageId: 'fam-2', family: true }),
  pt('submission-body', { clientMessageId: 'absent', family: true }),
  pt('items-by-kind', { kinds: ['message'], afterOrdinal: 0, limit: 10 }),
  pt('items-by-kind', { kinds: ['tool-call'], afterOrdinal: 0, limit: 10, outputs: 'preview' }),
  pt('history-items', { keys: ['orca:user:msg-1', 'stored-tool'] }),
  pt('claude-history-prompts', {
    sessionId: 'sess-a',
    uuids: ['00000000-0000-0000-0000-000000000000']
  }),
  pt('context-usage'),
  pt('thread-goal-source'),
  pt('claude-snapshot'),
  pt('named-turn', { turnId: 'p:space%20here:id' }),
  pt('named-turn', { turnId: 'removed-turn' }),
  pt('message-options', { clientMessageId: 'msg-1' }),
  pt('latest-prompt'),
  pt('outgrown-child', { input: { fence: 9, nextClientMessageId: 'msg-sub-2' } }),
  pt('history-source-items', { clientMessageIds: ['msg-1', 'msg-sub-2'] }),
  pt('saved-content'),
  pt('fork-boundary', { itemId: 'assist-1', compareSubmissions: true }),
  pt('fork-marker-group', { boundary: { kind: 'item', itemId: 'assist-1' } }),
  pt('projected-stop-notes', { afterOrdinal: 0, limit: 10 }),
  pt('acp-history', {
    agent: 'claude',
    sessionId: 'sess-a',
    providerSessionId: 'space here',
    after: null
  }),
  pt('acp-history-rows', { itemIds: ['orca:user:msg-1', 'turn'] }),
  pt('acp-history-items', { itemIds: ['orca:user:msg-1', 'stored-tool'] }),
  pt('rewind-target', { itemId: 'orca:user:msg-1' }),
  pt('rewind-target', { itemId: 'assist-1' }),
  pt('rewind-cut', {
    target: { itemId: 'orca:user:msg-1', provider: 'claude', nativeId: 'prov-1', portable: true }
  })
]
