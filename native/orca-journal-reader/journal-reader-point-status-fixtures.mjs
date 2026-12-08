export function seedPointStatus(db) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS journal_items_unsettled
      ON journal_items(session_id, epoch, ordinal, item_id)
      WHERE hidden=0 AND (lifecycle_state IN ('running','pending') OR live_work=1);
    CREATE INDEX IF NOT EXISTS journal_items_unverifiable_turn
      ON journal_items(session_id, epoch, ordinal, item_id)
      WHERE hidden=0 AND kind IN ('turn','status') AND lifecycle_state='unverifiable';
    CREATE INDEX IF NOT EXISTS journal_items_unverified_end
      ON journal_items(session_id, epoch, ordinal, item_id)
      WHERE hidden=0 AND unverified_end=1;
    CREATE INDEX IF NOT EXISTS journal_items_interrupted_root
      ON journal_items(session_id, epoch, turn_completed_at, sequence, sequence_index, ordinal, item_id)
      WHERE hidden=0 AND root=1 AND kind IN ('turn','status') AND lifecycle_state='interrupted';
    CREATE INDEX IF NOT EXISTS journal_items_teardown_turn
      ON journal_items(session_id, epoch, sequence, sequence_index, ordinal)
      WHERE hidden=0 AND root=1 AND turn_id IS NOT NULL AND queue_command_turn=0;
    CREATE INDEX IF NOT EXISTS journal_items_raw_turn_marker
      ON journal_items(session_id, epoch, sequence, ordinal)
      WHERE turn_marker=1;
    CREATE INDEX IF NOT EXISTS journal_items_turn_marker
      ON journal_items(session_id, epoch, sequence, sequence_index, ordinal)
      WHERE hidden=0 AND turn_marker=1;
    CREATE INDEX IF NOT EXISTS journal_items_status_pending
      ON journal_items(session_id, epoch, sequence, sequence_index, ordinal)
      WHERE hidden=0 AND kind IN ('approval','question') AND lifecycle_state='pending';
    CREATE INDEX IF NOT EXISTS journal_items_raw_context_clear
      ON journal_items(session_id, epoch, sequence)
      WHERE context_clear=1;
    CREATE INDEX IF NOT EXISTS journal_items_status_tool
      ON journal_items(session_id, epoch, turn_item_id, sequence, sequence_index, ordinal)
      WHERE hidden=0 AND root=1 AND kind IN ('tool-call','diff');
    CREATE INDEX IF NOT EXISTS journal_items_status_turn
      ON journal_items(session_id, epoch, sequence, sequence_index, ordinal)
      WHERE hidden=0 AND turn_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS journal_items_status_prompt
      ON journal_items(session_id, epoch, sequence, sequence_index, ordinal)
      WHERE hidden=0 AND prompt=1;
    CREATE INDEX IF NOT EXISTS journal_items_stop_turn
      ON journal_items(session_id, epoch, turn_item_id, ordinal)
      WHERE hidden=0;
    CREATE INDEX IF NOT EXISTS journal_items_usage_limit_status
      ON journal_items(session_id, epoch, turn_item_id, sequence, sequence_index, ordinal, item_id)
      WHERE hidden=0 AND root=1 AND kind='status' AND turn_item_id IS NOT NULL
        AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.failure.kind') END)='usageLimitReached';

    INSERT INTO agent_session_records (session_id, record_json) VALUES (
      'sess-stat',
      '{"schemaVersion":2,"sessionId":"sess-stat","location":{"executionHostId":"local","wslDistro":null,"workspaceId":"ws-1","workspaceKind":"folder"},"provider":"claude","providerHandleChain":[],"accountHome":{"variable":"CLAUDE_CONFIG_DIR","path":"/home/work/.claude"},"createdAt":100,"updatedAt":200,"lease":{"sessionId":"sess-stat","runtimeKind":"native","runtimeFence":20,"handoffStage":null,"provenHandleLinkId":null,"ownerProcess":null,"reservedSpawnToken":null,"leaseDeadlineAt":0,"lastRenewedAt":0,"handoffOperationId":null,"claimKeyId":"test-key","claimStatus":"reserved","unreconciled":false,"deathEvidence":null}}'
    );

    INSERT INTO journal_chat_state (
      session_id, workspace_id, epoch, context_boundary, last_sequence, queue_revision, last_activity_at, highest_fence
    ) VALUES
    ('sess-stat', 'ws-1', 'epoch-stat', 1, 10, 2, 5000, 20),
    ('sess-ul', 'ws-1', 'epoch-ul', 1, 6, 1, 4000, 15);

    INSERT INTO journal_items (
      session_id, epoch, item_id, owner_fence, sequence, sequence_index, ordinal, revision,
      hidden, root, kind, message_role, prompt, turn_id, opener_item_id, turn_item_id,
      turn_scope_kind, turn_marker, lifecycle_state, assistant_prose, payload_json
    ) VALUES
    (
      'sess-stat', 'epoch-stat', 'orca:u-s1', 20, 1, 0, 1, 1,
      0, 1, 'message', 'user', 1, NULL, NULL, NULL,
      'thread', 0, NULL, 0,
      '{"itemId":"orca:u-s1","sequence":1,"sequenceIndex":0,"revision":1,"observedAt":1000,"turnScope":{"kind":"thread"},"body":{"kind":"message","role":"user","blocks":[{"type":"text","text":"Check status"}]}}'
    ),
    (
      'sess-stat', 'epoch-stat', 'turn-s1', 20, 2, 0, 2, 1,
      0, 1, 'turn', NULL, 0, 't-s1', 'orca:u-s1', NULL,
      'thread', 1, 'running', 0,
      '{"itemId":"turn-s1","sequence":2,"sequenceIndex":0,"revision":1,"observedAt":1100,"turnScope":{"kind":"thread"},"body":{"kind":"turn","turnId":"t-s1","state":"running","userItemId":"orca:u-s1","startedAt":1100}}'
    ),
    (
      'sess-stat', 'epoch-stat', 'tool-s1', 20, 3, 0, 3, 1,
      0, 1, 'tool-call', NULL, 0, NULL, NULL, 'turn-s1',
      'turn', 0, 'running', 0,
      '{"itemId":"tool-s1","sequence":3,"sequenceIndex":0,"revision":1,"observedAt":1200,"turnScope":{"kind":"turn","turnItemId":"turn-s1"},"body":{"kind":"tool-call","name":"Bash","state":"running","input":{"command":"ls -la"},"output":{"head":"","truncated":false}}}'
    ),
    (
      'sess-ul', 'epoch-ul', 'orca:u-ul1', 15, 1, 0, 1, 1,
      0, 1, 'message', 'user', 1, NULL, NULL, NULL,
      'thread', 0, NULL, 0,
      '{"itemId":"orca:u-ul1","sequence":1,"sequenceIndex":0,"revision":1,"observedAt":1000,"turnScope":{"kind":"thread"},"body":{"kind":"message","role":"user","blocks":[{"type":"text","text":"Run task"}]}}'
    ),
    (
      'sess-ul', 'epoch-ul', 'turn-ul1', 15, 2, 0, 2, 1,
      0, 1, 'turn', NULL, 0, 't-ul1', 'orca:u-ul1', NULL,
      'thread', 1, 'failed', 0,
      '{"itemId":"turn-ul1","sequence":2,"sequenceIndex":0,"revision":1,"observedAt":1100,"turnScope":{"kind":"thread"},"body":{"kind":"turn","turnId":"t-ul1","state":"failed","outcome":"failure","userItemId":"orca:u-ul1","completedAt":1200}}'
    ),
    (
      'sess-ul', 'epoch-ul', 'status-ul1', 15, 3, 0, 3, 1,
      0, 1, 'status', NULL, 0, NULL, NULL, 'turn-ul1',
      'turn', 0, NULL, 0,
      '{"itemId":"status-ul1","sequence":3,"sequenceIndex":0,"revision":1,"observedAt":1200,"turnScope":{"kind":"turn","turnItemId":"turn-ul1"},"body":{"kind":"status","text":"Usage limit","tone":"error","failure":{"kind":"usageLimitReached","usageLimit":{"resetsAt":99999}}}}'
    );

    INSERT INTO journal_submission_attempts (
      session_id, epoch, message_id, attempt_sequence, attempt_index, current, item_id,
      ordinal, dispatch_state, accepted_sequence, submitted_sequence, dispatch_fence,
      submitted_at, facts_json, payload_json
    ) VALUES (
      'sess-stat', 'epoch-stat', 'msg-stat-p', 1, 0, 1, 'orca:msg-stat-p',
      1, 'pending', 4, 3, 20,
      1500,
      '{"admission":{"fence":20},"ended":false}',
      '{"clientMessageId":"msg-stat-p","fence":20,"payloadFingerprint":"fp","dispatchState":"pending","providerItemId":null,"reason":null,"submittedAt":1500,"resolvedAt":null,"submittedSequence":3,"acceptedSequence":4,"handedOverAt":1501}'
    );

    INSERT INTO journal_queue_cards (
      session_id, epoch, message_id, revision, state, position, payload_json
    ) VALUES (
      'sess-stat', 'epoch-stat', 'q-stat-1', 1, 'waiting', 1.0,
      '{"messageId":"q-stat-1","position":1,"body":{"kind":"message","role":"user","blocks":[{"type":"text","text":"Next queued"}]},"fingerprint":"qfp","state":"waiting","holdReason":null,"returnedReason":null,"returnedRejection":null,"consumedAs":null,"queuedAt":{"epoch":"epoch-stat","sequence":5},"deliveryMode":"steer"}'
    );

    INSERT INTO journal_submission_attempts (
      session_id, epoch, message_id, attempt_sequence, attempt_index, current, item_id,
      ordinal, dispatch_state, accepted_sequence, admission_family_id, admission_body_json, payload_json
    ) VALUES (
      'sess-stat', 'epoch-stat', 'msg-hand', 1, 0, 1, 'orca:msg-hand',
      11, 'pending', 9, NULL,
      '{"kind":"message","role":"user","blocks":[{"type":"text","text":"Handed over pending"}]}',
      '{"clientMessageId":"msg-hand","handoverRecorded":true,"queuedMessageId":"q-stat-1","acceptedSequence":9}'
    );
  `)
  seedUnreachedHistory(db)
  seedQuietAnswer(db, 'sess-quiet-teardown', [
    ['tool-call', { kind: 'tool-call', name: 'TaskStop', input: {}, state: 'completed' }]
  ])
  seedQuietAnswer(db, 'sess-quiet-boundary', [
    [
      'status',
      { kind: 'status', text: '', providerFrame: { provider: 'orca', kind: 'reply-boundary' } }
    ],
    ['tool-call', { kind: 'tool-call', name: 'Bash', input: {}, state: 'completed' }]
  ])
  seedQuietAnswer(db, 'sess-quiet-work', [
    ['tool-call', { kind: 'tool-call', name: 'Bash', input: {}, state: 'completed' }]
  ])
  seedQuietAnswer(db, 'sess-mixed-trailing', [], 'Done. NO_REPLY')
  seedQuietAnswer(db, 'sess-mixed-leading', [], 'NO_REPLY Done')
  seedQuietAnswer(db, 'sess-mixed-lines', [], 'Summary line\n\nNO_REPLY\n')
  seedQuietAnswer(db, 'sess-mixed-indent', [], '  \u65e5\u672c\nNO_REPLY')
  seedQuietAnswer(db, 'sess-mixed-bom', [], '\ufeffNO_REPLY')
}

/** A bot turn that answered, did `after`, then ended on the quiet marker. */
function seedQuietAnswer(db, session, after, last = 'NO_REPLY') {
  db.prepare(`INSERT INTO journal_chat_state (
      session_id, workspace_id, epoch, context_boundary, last_sequence, queue_revision, last_activity_at, highest_fence
    ) VALUES (?, 'ws-1', 'epoch-q', 1, 9, 1, 9000, 20)`).run(session)
  const insert = db.prepare(`INSERT INTO journal_items (
      session_id, epoch, item_id, owner_fence, sequence, sequence_index, ordinal, revision,
      hidden, root, kind, message_role, prompt, turn_id, turn_item_id, turn_scope_kind,
      turn_marker, assistant_prose, payload_json
    ) VALUES (?, 'epoch-q', ?, 20, ?, 0, ?, 1, 0, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const message = (role, text) => [
    'message',
    { kind: 'message', role, blocks: [{ type: 'text', text }] }
  ]
  const rows = [
    message('user', 'Go'),
    ['turn', { kind: 'turn', turnId: 't-q', state: 'completed', outcome: 'success' }],
    message('assistant', 'Report'),
    ...after,
    message('assistant', last)
  ]
  rows.forEach(([kind, body], index) => {
    const id = `q-${index}`
    const turnScope = index < 2 ? { kind: 'thread' } : { kind: 'turn', turnItemId: 'q-1' }
    const turn = kind === 'turn'
    insert.run(
      session,
      id,
      index + 1,
      index + 1,
      kind,
      body.role ?? null,
      body.role === 'user' ? 1 : 0,
      turn ? body.turnId : null,
      turnScope.turnItemId ?? null,
      turnScope.kind,
      turn ? 1 : 0,
      body.role === 'assistant' ? 1 : 0,
      JSON.stringify({
        itemId: id,
        sequence: index + 1,
        sequenceIndex: 0,
        revision: 1,
        observedAt: index + 1,
        turnScope,
        body
      })
    )
  })
}

/** The newest rows decide every walk, so older unreadable payloads must never be loaded. */
function seedUnreachedHistory(db) {
  db.prepare(`INSERT INTO journal_chat_state (
      session_id, workspace_id, epoch, context_boundary, last_sequence, queue_revision, last_activity_at, highest_fence
    ) VALUES ('sess-lazy', 'ws-1', 'epoch-lazy', 1, 6, 1, 6000, 20)`).run()
  const insert = db.prepare(`INSERT INTO journal_items (
      session_id, epoch, item_id, owner_fence, sequence, sequence_index, ordinal, revision,
      hidden, root, kind, message_role, prompt, turn_id, turn_scope_kind, turn_marker,
      assistant_prose, payload_json
    ) VALUES ('sess-lazy', 'epoch-lazy', ?, 20, ?, 0, ?, 1, 0, 1, ?, ?, ?, ?, 'thread', ?, ?, ?)`)
  const add = (id, sequence, columns, body) => {
    const { kind, role = null, prompt = 0, turnId = null, prose = 0 } = columns
    const payload = body
      ? JSON.stringify({
          itemId: id,
          sequence,
          sequenceIndex: 0,
          revision: 1,
          observedAt: sequence,
          turnScope: { kind: 'thread' },
          body
        })
      : 'unreadable'
    const marker = turnId ? 1 : 0
    insert.run(id, sequence, sequence, kind, role, prompt, turnId, marker, prose, payload)
  }
  const message = (role, text) => ({ kind: 'message', role, blocks: [{ type: 'text', text }] })
  const turn = { kind: 'turn', turnId: 't-new', state: 'completed', outcome: 'success' }
  add('old-turn', 1, { kind: 'turn', turnId: 't-old' })
  add('old-prose', 2, { kind: 'message', role: 'assistant', prose: 1 })
  add('old-prompt', 3, { kind: 'message', role: 'user', prompt: 1 })
  add('new-prompt', 4, { kind: 'message', role: 'user', prompt: 1 }, message('user', 'Go'))
  add('new-turn', 5, { kind: 'turn', turnId: 't-new' }, turn)
  add('new-prose', 6, { kind: 'message', role: 'assistant', prose: 1 }, message('assistant', 'Ok'))
}

const pt = (kind, fields = {}, sessionId = 'sess-stat') => ({
  kind: 'point',
  request: { sessionId, operation: { kind, ...fields } }
})

const AUTH_STAT = {
  record: { currentFence: 20, ownerObservation: { claimStatus: 'claimed' } },
  child: { fence: 20, heldSends: ['msg-stat-p'] },
  handingOver: [],
  continuingUnadmitted: [],
  finalizing: [],
  handoverCount: 0,
  operationalRevision: 1,
  handle: 'h1',
  openedThrough: { epoch: 'epoch-stat', sequence: 10 },
  stop: null
}

const Q_FACTS = { reopenFloor: null, mail: [] }

export const POINT_STATUS_OPERATIONS = [
  pt('generation', { input: { teardownAnchors: true, itemIds: ['tool-s1'] } }),
  pt('generation', { input: { startKey: 'k1' } }),
  pt('request-failure', { requestKind: 'turn', id: 'turn-s1' }),
  pt('request-failure', { requestKind: 'turn', id: 'turn-ul1' }, 'sess-ul'),
  pt('running-request', {}),
  pt('status-indicators', { input: { start: 0, floor: 0 } }),
  pt('status-state', { currentFence: 20 }),
  pt('status-state', { currentFence: 15 }, 'sess-ul'),
  pt('status-state', { currentFence: 20 }, 'sess-lazy'),
  ...[
    'sess-quiet-teardown',
    'sess-quiet-boundary',
    'sess-quiet-work',
    'sess-mixed-trailing',
    'sess-mixed-leading',
    'sess-mixed-lines',
    'sess-mixed-indent',
    'sess-mixed-bom'
  ].map((session) =>
    pt(
      'observer',
      {
        input: {
          authority: { ...AUTH_STAT, openedThrough: { epoch: 'epoch-q', sequence: 9 } },
          start: 0,
          floor: 0,
          botSession: true
        }
      },
      session
    )
  ),
  pt('usage-limit-cut', {}, 'sess-ul'),
  pt('usage-limit-cut-bounded', { maxRows: 10 }, 'sess-ul'),
  pt('usage-limit-cut-bounded', { maxRows: 1 }, 'sess-ul'),
  pt('orca-stop-cut', {}, 'sess-ul'),
  pt('work', { input: { authority: AUTH_STAT, operation: { kind: 'state' } } }),
  pt(
    'work',
    {
      input: {
        authority: {
          ...AUTH_STAT,
          record: {
            currentFence: 20,
            ownerObservation: { claimStatus: 'claimed', unreconciled: true }
          },
          child: null
        },
        operation: { kind: 'state' }
      }
    },
    'sess-stat'
  ),
  pt(
    'work',
    {
      input: {
        authority: { ...AUTH_STAT, child: { fence: 20, heldSends: ['msg-hand'] } },
        operation: { kind: 'state' }
      }
    },
    'sess-stat'
  ),
  pt('work', {
    input: {
      authority: AUTH_STAT,
      operation: { kind: 'input', now: 2000, facts: Q_FACTS, allowSteer: true }
    }
  }),
  pt('work', { input: { authority: AUTH_STAT, operation: { kind: 'opening-send', fence: 20 } } }),
  pt('work', { input: { authority: AUTH_STAT, operation: { kind: 'turn' } } }),
  pt('work', { input: { authority: AUTH_STAT, operation: { kind: 'child-work' } } }),
  pt('work', { input: { authority: AUTH_STAT, operation: { kind: 'item', itemId: 'tool-s1' } } }),
  pt('work', {
    input: {
      authority: AUTH_STAT,
      operation: { kind: 'attempt-ended', clientMessageId: 'msg-stat-p' }
    }
  }),
  pt('work', {
    input: {
      authority: AUTH_STAT,
      operation: {
        kind: 'send',
        submission: {
          clientMessageId: 'msg-stat-p',
          fence: 20,
          payloadFingerprint: 'fp',
          dispatchState: 'pending',
          providerItemId: null,
          reason: null,
          submittedAt: 1500,
          resolvedAt: null
        }
      }
    }
  }),
  pt('observer', { input: { authority: AUTH_STAT, start: 0, floor: 0, botSession: false } }),
  pt('queue', {
    operation: {
      kind: 'eligible-input-card',
      authority: AUTH_STAT,
      allowSteer: true,
      now: 2000,
      facts: Q_FACTS
    }
  })
]
