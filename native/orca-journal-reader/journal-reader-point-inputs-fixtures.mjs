export function seedPointInputs(db) {
  db.exec(`
    ALTER TABLE journal_send_receipts ADD COLUMN cursor_sequence INTEGER NOT NULL DEFAULT 8;
    CREATE TABLE journal_edit_leases (
      session_id TEXT NOT NULL, epoch TEXT NOT NULL, owner_id TEXT NOT NULL,
      caller_key TEXT NOT NULL, edit_id TEXT NOT NULL, message_id TEXT NOT NULL,
      card_revision INTEGER NOT NULL, expires_at REAL NOT NULL,
      PRIMARY KEY(session_id, epoch, owner_id, caller_key, edit_id)
    ) WITHOUT ROWID;
    CREATE TABLE journal_queue_clear_members (
      session_id TEXT NOT NULL, epoch TEXT NOT NULL, message_id TEXT NOT NULL,
      PRIMARY KEY(session_id, epoch, message_id)
    ) WITHOUT ROWID;

    CREATE INDEX IF NOT EXISTS journal_submission_queued_card
      ON journal_submission_attempts(session_id, epoch, (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.queuedMessageId') END)) WHERE current=1;
    CREATE INDEX IF NOT EXISTS journal_submission_queued_card_settled
      ON journal_submission_attempts(session_id, epoch, (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.queuedMessageId') END)) WHERE current=1 AND dispatch_state IN ('accepted','rejected');
    CREATE INDEX IF NOT EXISTS journal_submission_head
      ON journal_submission_attempts(session_id, epoch, message_id) WHERE current=1;
    CREATE INDEX IF NOT EXISTS journal_submission_family
      ON journal_submission_attempts(session_id,epoch,admission_family_id,attempt_sequence,attempt_index,ordinal) WHERE current=1;
    CREATE INDEX IF NOT EXISTS journal_submission_recovery
      ON journal_submission_attempts(session_id,epoch,ordinal,message_id)
      WHERE current=1 AND (dispatch_state='pending' OR (dispatch_state='unknown' AND recovered=0));
    CREATE INDEX IF NOT EXISTS journal_items_queue_eligible_turn
      ON journal_items(session_id, epoch, sequence, sequence_index, ordinal)
      WHERE hidden=0 AND turn_marker=1 AND (queue_command_turn=0 OR queue_failed_outcome=0 OR queue_failed_at>0);
    CREATE INDEX IF NOT EXISTS journal_queue_consumed_as
      ON journal_queue_cards(session_id, epoch, message_id, (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.consumedAs') END))
      WHERE (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.consumedAs') END) IS NOT NULL;
    CREATE INDEX IF NOT EXISTS journal_items_root_turn_position
      ON journal_items(session_id, epoch, sequence, sequence_index, ordinal, item_id)
      WHERE hidden=0 AND root=1 AND turn_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS journal_items_opener_sequence
      ON journal_items(session_id, epoch, opener_item_id, sequence)
      WHERE hidden=0 AND root=1 AND turn_id IS NOT NULL;

    INSERT INTO journal_submission_attempts (
      session_id, epoch, message_id, attempt_sequence, attempt_index, current, item_id,
      ordinal, dispatch_state, accepted_sequence, submitted_sequence, dispatch_fence,
      signed_out, recovered, stopped_history, covers_stopped_history, payload_json
    ) VALUES (
      'sess-a', 'epoch-a', 'msg-pend', 1, 0, 1, 'orca:user:msg-pend',
      15, 'pending', 14, 12, 9,
      0, 0, 0, 0,
      '{"clientMessageId":"msg-pend","fence":9,"payloadFingerprint":"fp","dispatchState":"pending","providerItemId":null,"reason":null,"submittedAt":120,"resolvedAt":null,"submittedSequence":12,"acceptedSequence":14}'
    ), (
      'sess-a', 'epoch-a', 'msg-unk', 1, 0, 1, 'orca:user:msg-unk',
      16, 'unknown', 13, 12, 9,
      0, 1, 1, 0,
      '{"clientMessageId":"msg-unk","fence":9,"payloadFingerprint":"fp","dispatchState":"unknown","providerItemId":null,"reason":null,"submittedAt":130,"resolvedAt":null,"submittedSequence":12,"acceptedSequence":13,"recovered":true}'
    );

    INSERT INTO journal_queue_cards (
      session_id, epoch, message_id, revision, state, position, payload_json
    ) VALUES (
      'sess-a', 'epoch-a', 'q-wait', 1, 'waiting', 1.0,
      '{"messageId":"q-wait","position":1,"body":{"kind":"message","role":"user","blocks":[{"type":"text","text":"Queued text"}]},"fingerprint":"x","state":"waiting","holdReason":null,"returnedReason":null,"returnedRejection":null,"consumedAs":null,"queuedAt":{"epoch":"epoch-a","sequence":10}}'
    ), (
      'sess-a', 'epoch-a', 'q-ret', 1, 'returned', 2.0,
      '{"messageId":"q-ret","position":2,"body":{"kind":"message","role":"user","blocks":[{"type":"text","text":"Returned text"}]},"fingerprint":"y","state":"returned","holdReason":null,"returnedReason":"failed","returnedRejection":null,"consumedAs":null,"queuedAt":{"epoch":"epoch-a","sequence":11}}'
    );

    INSERT INTO journal_chat_state (
      session_id, workspace_id, epoch, context_boundary, last_sequence, queue_revision, last_activity_at, highest_fence
    ) VALUES ('sess-mail', 'ws-1', 'epoch-mail', 1, 5, 1, 5000, 20);
    INSERT INTO journal_queue_cards (
      session_id, epoch, message_id, revision, state, position, payload_json
    ) VALUES (
      'sess-mail', 'epoch-mail', 'q-mail', 1, 'waiting', 1.0,
      '{"messageId":"q-mail","position":1,"body":{"kind":"message","role":"user","from":{"kind":"agent","agentId":"bot-x","orchestration":{"message":"mail-notice","messageId":"m1"}},"blocks":[{"type":"text","text":"Mail text"}]},"fingerprint":"m","state":"waiting","holdReason":null,"returnedReason":null,"returnedRejection":null,"consumedAs":null,"queuedAt":{"epoch":"epoch-mail","sequence":4},"deliveryMode":"queue"}'
    ), (
      'sess-mail', 'epoch-mail', 'q-person', 1, 'waiting', 2.0,
      '{"messageId":"q-person","position":2,"body":{"kind":"message","role":"user","blocks":[{"type":"text","text":"Person text"}]},"fingerprint":"p","state":"waiting","holdReason":null,"returnedReason":null,"returnedRejection":null,"consumedAs":null,"queuedAt":{"epoch":"epoch-mail","sequence":5},"deliveryMode":"queue"}'
    );
  `)
}

const pt = (kind, fields = {}, sessionId = 'sess-a') => ({
  kind: 'point',
  request: { sessionId, operation: { kind, ...fields } }
})

const ir = (kind, fields = {}) => pt('input-read', { operation: { kind, ...fields } })
const qr = (kind, fields = {}, sessionId = 'sess-a') =>
  pt('queue', { operation: { kind, ...fields } }, sessionId)

export const POINT_INPUT_OPERATIONS = [
  ir('latest-submission', { fence: 9 }),
  ir('latest-submission', { fence: 99 }),
  ir('first-queued'),
  ir('entered-submissions'),
  ir('sending-submissions'),
  ir('pending-submissions'),
  ir('unsettled-submissions'),
  ir('recoverable-submissions'),
  ir('recovered-unknown-ids'),
  ir('accepted-submissions'),
  ir('accepted-inputs-after', { sequence: 5 }),
  ir('linked-to', { messageId: 'q-2' }),
  ir('input-for-item', { itemId: 'orca:user:msg-sub-2' }),
  ir('input-for-item', { itemId: 'absent' }),
  ir('input-ordinal', { clientMessageId: 'msg-sub-2' }),
  ir('input-ordinal', { clientMessageId: 'absent' }),
  ir('input-count'),
  ir('capture-keys', { present: ['extra-key'] }),
  ir('newest-turn'),
  ir('earlier-operations', { operationIds: ['msg-sub-2', 'q-2'], beforeSequence: 99 }),
  ir('submission-at', { sequence: 12 }),
  ir('signed-out-at', { fence: 9 }),
  ir('sent-after', { sequence: 7 }),
  ir('accepted-after', { sequence: 7 }),
  ir('stopped-history-inputs', { excluding: 'none', afterSequence: 0 }),
  ir('latest-accepted-handover'),
  ir('batch', { reads: [{ kind: 'input-count' }, { kind: 'latest-accepted-handover' }] }),
  qr('list'),
  qr('get', { messageId: 'q-wait' }),
  qr('get', { messageId: 'absent' }),
  qr('revision'),
  qr('cleared-through'),
  qr('next-input-card', { now: 500, steer: false, automatic: true, facts: { reopenFloor: null } }),
  qr(
    'next-input-card',
    { now: 500, steer: false, automatic: true, facts: { reopenFloor: null } },
    'sess-mail'
  ),
  qr(
    'next-input-card',
    {
      now: 500,
      steer: false,
      automatic: true,
      facts: {
        reopenFloor: null,
        mail: [
          [
            JSON.stringify({
              kind: 'agent',
              agentId: 'bot-x',
              orchestration: { message: 'mail-notice', messageId: 'm1' }
            }),
            'unavailable'
          ]
        ]
      }
    },
    'sess-mail'
  ),
  qr('failure-holds', { facts: { reopenFloor: null } }),
  qr('edit-held', { messageId: 'q-wait', now: 500 }),
  qr('returned', { now: 500 }),
  qr('pauses', { facts: { reopenFloor: null } }),
  qr('user-stop-in-force'),
  qr('reopen-mark'),
  pt('mail-observation', {
    attempt: {
      mailbox_handle: 'mb-1',
      message_id: 'm-1',
      session_id: 'sess-a',
      operation_id: 'msg-sub-2'
    }
  }),
  pt('mail-observation', {
    attempt: {
      mailbox_handle: 'mb-1',
      message_id: 'm-1',
      session_id: 'sess-a',
      operation_id: 'absent-mail'
    }
  })
]
