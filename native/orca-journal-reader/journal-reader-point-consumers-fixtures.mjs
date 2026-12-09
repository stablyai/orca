export function seedPointConsumers(db) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS journal_items_send_place
      ON journal_items(session_id, epoch, sequence, item_id)
      WHERE hidden=0 AND (kind IS NULL OR kind NOT IN ('tool-call','diff'));
    CREATE INDEX IF NOT EXISTS journal_items_turn_marker
      ON journal_items(session_id, epoch, turn_id, hidden, turn_marker, context_clear, lifecycle_state);
    CREATE INDEX IF NOT EXISTS journal_items_root_position
      ON journal_items(session_id, epoch, root, sequence, sequence_index, ordinal)
      WHERE hidden=0;
    CREATE INDEX IF NOT EXISTS journal_submission_steer
      ON journal_submission_attempts(session_id, epoch, steer_turn_item_id, accepted_sequence, ordinal)
      WHERE current=1;
    CREATE INDEX IF NOT EXISTS journal_submission_item
      ON journal_submission_attempts(session_id, epoch, item_id) WHERE current=1;
    CREATE INDEX IF NOT EXISTS journal_submission_provider_item
      ON journal_submission_attempts(session_id, epoch, provider_item_id) WHERE current=1;
    CREATE INDEX IF NOT EXISTS journal_submission_answered_turn
      ON journal_submission_attempts(session_id, epoch, (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.answeredInTurn.turnItemId') END)) WHERE current=1;
    CREATE INDEX IF NOT EXISTS journal_submission_submitted
      ON journal_submission_attempts(session_id, epoch, submitted_sequence) WHERE current=1;
    CREATE INDEX IF NOT EXISTS journal_submission_order
      ON journal_submission_attempts(session_id, epoch, submitted_at, ordinal, message_id)
      WHERE current=1 AND request_failure=0;
    CREATE INDEX IF NOT EXISTS journal_item_aliases_target
      ON journal_item_aliases(session_id, epoch, item_id);

    INSERT INTO journal_chat_state (
      session_id, workspace_id, epoch, context_boundary, last_sequence, queue_revision, last_activity_at, highest_fence
    ) VALUES (
      'sess-cons', 'ws-1', 'epoch-cons', 2, 12, 1, 9000, 10
    );

    INSERT INTO journal_chat_state (
      session_id, workspace_id, epoch, context_boundary, last_sequence, queue_revision, last_activity_at, highest_fence
    ) VALUES ('sess-nm-code', 'ws-1', 'epoch-sess-nm-code', 0, 1, 1, 1000, 10);
    INSERT INTO journal_items (
      session_id, epoch, item_id, owner_fence, sequence, sequence_index, ordinal, revision,
      hidden, root, kind, message_role, command_entry, prompt, turn_id, opener_item_id,
      turn_item_id, turn_scope_kind, turn_marker, context_clear, lifecycle_state,
      turn_completed_at, subagent_row, live_work, payload_json
    ) VALUES (
      'sess-nm-code', 'epoch-sess-nm-code', 'orca:sess-nm-code-1', 10, 1, 0, 1, 1,
      0, 1, 'message', 'user', 0, 1, NULL, NULL,
      NULL, 'thread', 0, 0, NULL, NULL, 0, 0,
      '{"itemId":"orca:sess-nm-code-1","sequence":1,"sequenceIndex":0,"revision":1,"observedAt":1000,"turnScope":{"kind":"thread"},"body":{"kind":"message","role":"user","origin":"connector","asker":{"source":"slack","name":"Alice","userId":"u1","url":"https://slack.example/c1","role":"owner","place":{"id":"C1"}},"connectorDelivery":{"account":"acct1","deliveryId":"deliv-sess-nm-code"},"blocks":[{"type":"image-ref","attachmentId":"img-1"},{"type":"text","text":"Explain \`[Image #1]\` please"}]}}'
    );

    INSERT INTO journal_chat_state (
      session_id, workspace_id, epoch, context_boundary, last_sequence, queue_revision, last_activity_at, highest_fence
    ) VALUES ('sess-nm-bare', 'ws-1', 'epoch-sess-nm-bare', 0, 1, 1, 1000, 10);
    INSERT INTO journal_items (
      session_id, epoch, item_id, owner_fence, sequence, sequence_index, ordinal, revision,
      hidden, root, kind, message_role, command_entry, prompt, turn_id, opener_item_id,
      turn_item_id, turn_scope_kind, turn_marker, context_clear, lifecycle_state,
      turn_completed_at, subagent_row, live_work, payload_json
    ) VALUES (
      'sess-nm-bare', 'epoch-sess-nm-bare', 'orca:sess-nm-bare-1', 10, 1, 0, 1, 1,
      0, 1, 'message', 'user', 0, 1, NULL, NULL,
      NULL, 'thread', 0, 0, NULL, NULL, 0, 0,
      '{"itemId":"orca:sess-nm-bare-1","sequence":1,"sequenceIndex":0,"revision":1,"observedAt":1000,"turnScope":{"kind":"thread"},"body":{"kind":"message","role":"user","origin":"connector","asker":{"source":"slack","name":"Alice","userId":"u1","url":"https://slack.example/c1","role":"owner","place":{"id":"C1"}},"connectorDelivery":{"account":"acct1","deliveryId":"deliv-sess-nm-bare"},"blocks":[{"type":"image-ref","attachmentId":"img-1"},{"type":"text","text":"[Image #1] Fix the layout"}]}}'
    );

    INSERT INTO journal_chat_state (
      session_id, workspace_id, epoch, context_boundary, last_sequence, queue_revision, last_activity_at, highest_fence
    ) VALUES ('sess-nm-mark', 'ws-1', 'epoch-sess-nm-mark', 0, 2, 1, 1000, 10);
    INSERT INTO journal_items (
      session_id, epoch, item_id, owner_fence, sequence, sequence_index, ordinal, revision,
      hidden, root, kind, message_role, command_entry, prompt, turn_id, opener_item_id,
      turn_item_id, turn_scope_kind, turn_marker, context_clear, lifecycle_state,
      turn_completed_at, subagent_row, live_work, payload_json
    ) VALUES
      ('sess-nm-mark', 'epoch-sess-nm-mark', 'orca:sess-nm-mark-1', 10, 1, 0, 1, 1,
      0, 1, 'message', 'user', 0, 1, NULL, NULL,
      NULL, 'thread', 0, 0, NULL, NULL, 0, 0,
      '{"itemId":"orca:sess-nm-mark-1","sequence":1,"sequenceIndex":0,"revision":1,"observedAt":1000,"turnScope":{"kind":"thread"},"body":{"kind":"message","role":"user","origin":"connector","asker":{"source":"slack","name":"Alice","userId":"u1","url":"https://slack.example/c1","role":"owner","place":{"id":"C1"}},"connectorDelivery":{"account":"acct1","deliveryId":"deliv-sess-nm-mark-1"},"blocks":[{"type":"text","text":"\\u0345"}]}}'),
      ('sess-nm-mark', 'epoch-sess-nm-mark', 'orca:sess-nm-mark-2', 10, 2, 0, 2, 1,
      0, 1, 'message', 'user', 0, 1, NULL, NULL,
      NULL, 'thread', 0, 0, NULL, NULL, 0, 0,
      '{"itemId":"orca:sess-nm-mark-2","sequence":2,"sequenceIndex":0,"revision":1,"observedAt":1000,"turnScope":{"kind":"thread"},"body":{"kind":"message","role":"user","origin":"connector","asker":{"source":"slack","name":"Alice","userId":"u1","url":"https://slack.example/c1","role":"owner","place":{"id":"C1"}},"connectorDelivery":{"account":"acct1","deliveryId":"deliv-sess-nm-mark-2"},"blocks":[{"type":"text","text":"Fix tests"}]}}');

    INSERT INTO journal_chat_state (
      session_id, workspace_id, epoch, context_boundary, last_sequence, queue_revision, last_activity_at, highest_fence
    ) VALUES ('sess-gh', 'ws-1', 'epoch-gh', 0, 1, 1, 1000, 10);
    INSERT INTO journal_items (
      session_id, epoch, item_id, owner_fence, sequence, sequence_index, ordinal, revision,
      hidden, root, kind, message_role, command_entry, prompt, turn_id, opener_item_id,
      turn_item_id, turn_scope_kind, turn_marker, context_clear, lifecycle_state,
      turn_completed_at, subagent_row, live_work, payload_json
    ) VALUES (
      'sess-gh', 'epoch-gh', 'orca:gh-1', 10, 1, 0, 1, 1,
      0, 1, 'message', 'user', 0, 1, NULL, NULL,
      NULL, 'thread', 0, 0, NULL, NULL, 0, 0,
      '{"itemId":"orca:gh-1","sequence":1,"sequenceIndex":0,"revision":1,"observedAt":1000,"turnScope":{"kind":"thread"},"body":{"kind":"message","role":"user","origin":"connector","asker":{"source":"github","name":"Sam","userId":"u9","url":"https://github.example/org/repo/issues/12","role":"member","place":{"kind":"issue","id":"org/repo#12"}},"connectorDelivery":{"account":"acct1","deliveryId":"deliv-gh"},"blocks":[{"type":"text","text":"Look at the failing check"}]}}'
    );

    INSERT INTO journal_chat_state (
      session_id, workspace_id, epoch, context_boundary, last_sequence, queue_revision, last_activity_at, highest_fence
    ) VALUES ('sess-big', 'ws-1', 'epoch-big', 0, 4201, 1, 1000, 10);
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4200)
    INSERT INTO journal_items (
      session_id, epoch, item_id, owner_fence, sequence, sequence_index, ordinal, revision,
      hidden, root, kind, message_role, command_entry, prompt, turn_id, opener_item_id,
      turn_item_id, turn_scope_kind, turn_marker, context_clear, lifecycle_state,
      turn_completed_at, subagent_row, live_work, payload_json
    )
    SELECT 'sess-big', 'epoch-big', 'big-' || i, 10, i, 0, i, 1,
      0, 1, 'message', 'assistant', 0, 0, NULL, NULL,
      'turn-big', 'turn', 0, 0, NULL, NULL, 0, 0,
      '{"itemId":"big-' || i || '","sequence":' || i || ',"sequenceIndex":0,"revision":1,"observedAt":' || i || ',"turnScope":{"kind":"turn","turnItemId":"turn-big"},"body":{"kind":"message","role":"assistant","blocks":[{"type":"text","text":"row ' || i || '"}]}}'
    FROM n;

    INSERT INTO journal_items (
      session_id, epoch, item_id, owner_fence, sequence, sequence_index, ordinal, revision,
      hidden, root, kind, message_role, command_entry, prompt, turn_id, opener_item_id,
      turn_item_id, turn_scope_kind, turn_marker, context_clear, lifecycle_state,
      turn_completed_at, subagent_row, live_work, payload_json
    ) VALUES
    (
      'sess-cons', 'epoch-cons', 'orca:msg-c1', 10, 1, 0, 1, 1,
      0, 1, 'message', 'user', 0, 1, NULL, NULL,
      NULL, 'thread', 0, 0, NULL, NULL, 0, 0,
      '{"itemId":"orca:msg-c1","sequence":1,"sequenceIndex":0,"revision":1,"observedAt":1000,"turnScope":{"kind":"thread"},"body":{"kind":"message","role":"user","origin":"connector","asker":{"source":"slack","name":"Alice","userId":"u1","url":"https://slack.example/c1","role":"owner","place":{"id":"C1"}},"connectorDelivery":{"account":"acct1","deliveryId":"deliv-1"},"blocks":[{"type":"text","text":"Hello **world** \`code\` $x+1$ [link](https://a.test)"}]}}'
    ),
    (
      'sess-cons', 'epoch-cons', 'turn-c1-row', 10, 2, 0, 2, 1,
      0, 1, 'turn', NULL, 0, 0, 'turn-c1', 'orca:msg-c1',
      NULL, 'thread', 1, 0, 'completed', 2000, 0, 0,
      '{"itemId":"turn-c1-row","sequence":2,"sequenceIndex":0,"revision":1,"observedAt":1500,"turnScope":{"kind":"thread"},"body":{"kind":"turn","turnId":"turn-c1","state":"completed","outcome":"success","userItemId":"orca:msg-c1","completedAt":2000}}'
    ),
    (
      'sess-cons', 'epoch-cons', 'asst-c1', 10, 3, 0, 3, 1,
      0, 1, 'message', 'assistant', 0, 0, NULL, NULL,
      'turn-c1-row', 'turn', 0, 0, NULL, NULL, 0, 0,
      '{"itemId":"asst-c1","sequence":3,"sequenceIndex":0,"revision":1,"observedAt":2100,"turnScope":{"kind":"turn","turnItemId":"turn-c1-row"},"body":{"kind":"message","role":"assistant","automationRun":{"runId":"run-99"},"blocks":[{"type":"text","text":"Assistant automated reply"}]}}'
    ),
    (
      'sess-cons', 'epoch-cons', 'tool-c1', 10, 4, 0, 4, 1,
      0, 1, 'tool-call', NULL, 0, 0, NULL, NULL,
      'turn-c1-row', 'turn', 0, 0, NULL, NULL, 0, 0,
      '{"itemId":"tool-c1","sequence":4,"sequenceIndex":0,"revision":1,"observedAt":2200,"turnScope":{"kind":"turn","turnItemId":"turn-c1-row"},"body":{"kind":"tool-call","name":"TodoWrite","input":{"todos":[{"content":"Ship Rust parity","status":"in_progress","activeForm":"Shipping"}]},"output":{"head":"ok","truncated":false}}}'
    ),
    (
      'sess-cons', 'epoch-cons', 'status-note-c1', 10, 5, 0, 5, 1,
      0, 1, 'status', NULL, 0, 0, NULL, NULL,
      NULL, 'thread', 0, 0, NULL, NULL, 0, 0,
      '{"itemId":"status-note-c1","sequence":5,"sequenceIndex":0,"revision":1,"observedAt":2300,"turnScope":{"kind":"thread"},"body":{"kind":"status","text":"Auto finished","presentation":"automation-result","automationResult":{"automationId":"auto-1","automationName":"Nightly","botName":"Helper","runId":"run-99","trigger":"schedule","outcome":"finished","result":"All good","at":2290,"readWith":"msg-c1"}}}'
    ),
    (
      'sess-cons', 'epoch-cons', 'orca:msg-c2', 10, 6, 0, 6, 1,
      0, 1, 'message', 'user', 0, 1, NULL, NULL,
      'turn-c1-row', 'turn', 0, 0, NULL, NULL, 0, 0,
      '{"itemId":"orca:msg-c2","sequence":6,"sequenceIndex":0,"revision":1,"observedAt":2400,"turnScope":{"kind":"turn","turnItemId":"turn-c1-row"},"body":{"kind":"message","role":"user","memorySource":"Docs <https://docs.example/ref>","connectorDelivery":{"account":"acct1","deliveryId":"deliv-2"},"blocks":[{"type":"text","text":"Steered note"}]}}'
    );

    INSERT INTO journal_submission_attempts (
      session_id, epoch, message_id, attempt_sequence, attempt_index, current, item_id,
      ordinal, dispatch_state, accepted_sequence, submitted_sequence, dispatch_fence,
      submitted_at, steer_turn_item_id, request_failure,
      admission_body_json, payload_json
    ) VALUES
    (
      'sess-cons', 'epoch-cons', 'msg-c1', 1, 0, 1, 'orca:msg-c1',
      1, 'accepted', 1, 1, 10,
      1000, NULL, 0,
      '{"kind":"message","role":"user","automationRun":{"runId":"run-99"},"blocks":[{"type":"text","text":"Kickoff"}]}',
      '{"clientMessageId":"msg-c1","fence":10,"payloadFingerprint":"fp-c1","dispatchState":"accepted","providerItemId":null,"reason":null,"submittedAt":1000,"resolvedAt":1010,"submittedSequence":1,"acceptedSequence":1,"answeredInTurn":{"via":"start","turnItemId":"turn-c1-row"}}'
    ),
    (
      'sess-cons', 'epoch-cons', 'msg-c2', 1, 0, 1, 'orca:msg-c2',
      2, 'accepted', 6, 5, 10,
      2400, 'turn-c1-row', 0,
      NULL,
      '{"clientMessageId":"msg-c2","fence":10,"payloadFingerprint":"fp-c2","dispatchState":"accepted","providerItemId":null,"reason":null,"submittedAt":2400,"resolvedAt":2410,"submittedSequence":5,"acceptedSequence":6,"queuedMessageId":"q-c2","answeredInTurn":{"via":"steer","turnItemId":"turn-c1-row"}}'
    );
  `)
  seedRemovedPlans(db)
}

/** `sess-plan` falls back to an older list; `sess-cleared` has only a removed plan. */
function seedRemovedPlans(db) {
  const state = db.prepare(`INSERT INTO journal_chat_state (
      session_id, workspace_id, epoch, context_boundary, last_sequence, queue_revision, last_activity_at, highest_fence
    ) VALUES (?, 'ws-1', 'epoch-plan', 0, 3, 1, 9000, 10)`)
  const item = db.prepare(`INSERT INTO journal_items (
      session_id, epoch, item_id, owner_fence, sequence, sequence_index, ordinal, revision,
      hidden, root, kind, turn_item_id, turn_scope_kind, payload_json
    ) VALUES (?, 'epoch-plan', ?, 10, ?, 0, ?, 1, 0, 1, ?, 'turn-p', 'turn', ?)`)
  const add = (sessionId, sequence, body) => {
    const itemId = `plan-${sequence}`
    const payload = {
      itemId,
      sequence,
      sequenceIndex: 0,
      revision: 1,
      observedAt: sequence,
      turnScope: { kind: 'turn', turnItemId: 'turn-p' },
      body
    }
    item.run(sessionId, itemId, sequence, sequence, body.kind, JSON.stringify(payload))
  }
  const steps = (input) => ({ kind: 'tool-call', name: 'update_steps', input, state: 'completed' })
  for (const sessionId of ['sess-plan', 'sess-cleared']) {
    state.run(sessionId)
    if (sessionId === 'sess-plan') {
      const entries = ['done', 'skipped', 'failed'].map((status) => ({ title: status, status }))
      add(sessionId, 1, steps({ steps: JSON.stringify(entries) }))
    }
    add(sessionId, 2, steps({ planId: 'acp-plan:x', steps: [{ title: 'Gone' }] }))
    add(sessionId, 3, {
      kind: 'status',
      text: 'Plan removed',
      providerFrame: {
        provider: 'antigravity',
        kind: 'plan_removed',
        payload: { head: '{"planId":"x"}', truncated: false }
      }
    })
  }
}

const pt = (kind, fields = {}, sessionId = 'sess-cons') => ({
  kind: 'point',
  request: { sessionId, operation: { kind, ...fields } }
})

export const POINT_CONSUMER_OPERATIONS = [
  pt('find-rows', {}, 'sess-a'),
  pt('find-rows', { after: null }, 'sess-cons'),
  pt(
    'find-rows',
    { after: { itemId: 'orca:msg-c1', sequence: 1, sequenceIndex: 0, ordinal: 1, revision: 1 } },
    'sess-cons'
  ),
  pt('naming-prompt', {}, 'sess-cons'),
  pt('naming-prompt', { hostStartedAt: 500 }, 'sess-cons'),
  pt('naming-prompt', { hostStartedAt: 5000 }, 'sess-cons'),
  pt('naming-prompt', {}, 'sess-nm-code'),
  pt('naming-prompt', {}, 'sess-nm-bare'),
  pt('naming-prompt', {}, 'sess-nm-mark'),
  pt('bot-memory-sources', { after: null }, 'sess-gh'),
  pt('operation-window', { anchors: { latestTurns: 1, indexedOnly: true } }, 'sess-big'),
  pt('automation-run', { messageId: 'msg-c1', inputIds: [] }, 'sess-cons'),
  pt('bot-memory-sources', { after: null }, 'sess-cons'),
  pt('bot-memory-sources', { after: 2 }, 'sess-cons'),
  pt('automation-result-notes', {}, 'sess-cons'),
  pt(
    'operation-window',
    { anchors: { operationIds: ['msg-c1'], throughAnchoredTurns: true } },
    'sess-cons'
  ),
  pt(
    'operation-window',
    { anchors: { itemIds: ['turn-c1-row'], throughAnchoredTurns: true } },
    'sess-cons'
  ),
  pt(
    'operation-window',
    { anchors: { itemIds: ['orca:msg-c1'], throughAnchoredTurns: true } },
    'sess-cons'
  ),
  pt(
    'operation-window',
    { anchors: { itemIds: ['asst-c1'], throughAnchoredTurns: true } },
    'sess-cons'
  ),
  pt(
    'operation-window',
    { anchors: { itemIds: ['orca:msg-c2'], throughAnchoredTurns: true } },
    'sess-cons'
  ),
  pt('operation-window', { anchors: { latestTurns: 1, indexedOnly: true } }, 'sess-cons'),
  pt(
    'operation-window',
    { anchors: { turnIds: ['turn-c1'], withoutToolOutput: true, turnShape: true } },
    'sess-cons'
  ),
  pt('turn-attribution', { turnId: 'turn-c1', through: 12 }, 'sess-cons'),
  pt('turn-attribution', { turnId: 'absent', through: 12 }, 'sess-cons'),
  pt('prompt-item', { end: 'first' }, 'sess-cons'),
  pt('prompt-item', { end: 'last' }, 'sess-cons'),
  pt('latest-task-list', {}, 'sess-cons'),
  pt('latest-task-list', {}, 'sess-b'),
  pt('latest-task-list', {}, 'sess-plan'),
  pt('latest-task-list', {}, 'sess-cleared'),
  pt('run-mentions', { runId: 'run-99' }, 'sess-cons'),
  pt('turn-ran-since', { openedAt: null }, 'sess-cons'),
  pt('turn-ran-since', { openedAt: 1500 }, 'sess-cons'),
  pt('turn-ran-since', { openedAt: 5000 }, 'sess-cons'),
  pt('ended-turn-count', {}, 'sess-cons'),
  pt('send-fingerprints', {}, 'sess-cons'),
  pt('operation-sent', { operationId: 'msg-c1' }, 'sess-cons'),
  pt('operation-sent', { operationId: 'q-c2' }, 'sess-cons'),
  pt('operation-sent', { operationId: 'absent' }, 'sess-cons'),
  pt('accepted-send-of-row', { itemId: 'orca:msg-c1' }, 'sess-cons'),
  pt('accepted-send-of-row', { itemId: null }, 'sess-cons'),
  pt('first-submitted-prompt', { sinceMs: 0 }, 'sess-cons'),
  pt('first-submitted-prompt', { sinceMs: 2000 }, 'sess-cons')
]
