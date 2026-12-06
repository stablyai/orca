import assert from 'node:assert/strict'

const FORK_LOCATION = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: 'ws-fork',
  workspaceKind: 'folder'
}

export function seedForkReads(db) {
  const claudeSid = 'claude-sess-fork-1'
  const record = {
    schemaVersion: 2,
    sessionId: 'sess-fork-1',
    location: FORK_LOCATION,
    provider: 'claude',
    providerHandleChain: [
      {
        linkId: 'link-fork-1',
        handle: { provider: 'claude', sessionId: claudeSid, leafUuid: null },
        origin: 'created',
        mintedAtFence: 40,
        observedAt: 100
      }
    ],
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/work/.claude' },
    createdAt: 100,
    updatedAt: 200,
    lease: {
      sessionId: 'sess-fork-1',
      runtimeKind: 'native',
      runtimeFence: 40,
      handoffStage: null,
      provenHandleLinkId: 'link-fork-1',
      ownerProcess: null,
      reservedSpawnToken: null,
      leaseDeadlineAt: 0,
      lastRenewedAt: 0,
      handoffOperationId: null,
      claimKeyId: 'test-key',
      claimStatus: 'reserved',
      unreconciled: false,
      deathEvidence: null
    }
  }

  db.prepare('INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)').run(
    'sess-fork-1',
    JSON.stringify(record)
  )
  db.prepare(
    `INSERT INTO journal_chat_state (
      session_id, workspace_id, epoch, context_boundary, last_sequence, retained_sequence, queue_revision, last_activity_at, highest_fence, submissions_revision
    ) VALUES ('sess-fork-1', 'ws-fork', 'epoch-fork-1', 1, 8, 0, 1, 8000, 40, 1)`
  ).run()

  const insertItem = db.prepare(
    `INSERT INTO journal_items (
      session_id, epoch, item_id, owner_fence, sequence, sequence_index, ordinal, revision,
      hidden, root, kind, message_role, prompt, turn_id, provider_turn_id, opener_item_id,
      turn_item_id, turn_scope_kind, turn_marker, lifecycle_state, payload_json, placement_json, wire_version, wire_json
    ) VALUES (?, ?, ?, 40, ?, 0, ?, 1, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )

  // Clear before active context
  insertItem.run(
    'sess-fork-1',
    'epoch-fork-1',
    'orca:f-clear',
    1,
    1,
    1,
    'status',
    null,
    0,
    null,
    null,
    null,
    null,
    'thread',
    1,
    null,
    JSON.stringify({
      itemId: 'orca:f-clear',
      sequence: 1,
      sequenceIndex: 0,
      revision: 1,
      observedAt: 1000,
      turnScope: { kind: 'thread' },
      body: { kind: 'status', text: 'Cleared', contextClear: true }
    }),
    null,
    null,
    null
  )
  db.prepare(
    "UPDATE journal_items SET context_clear=1 WHERE session_id='sess-fork-1' AND item_id='orca:f-clear'"
  ).run()

  // Turn 1 user + turn + assistant + notice + running question (omitted)
  insertItem.run(
    'sess-fork-1',
    'epoch-fork-1',
    'orca:f-u1',
    2,
    2,
    1,
    'message',
    'user',
    1,
    null,
    null,
    null,
    null,
    'thread',
    0,
    null,
    JSON.stringify({
      itemId: 'orca:f-u1',
      sequence: 2,
      sequenceIndex: 0,
      revision: 1,
      observedAt: 2000,
      turnScope: { kind: 'thread' },
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'First question' }] }
    }),
    JSON.stringify({ itemId: 'orca:f-u1', observedAt: 2000, turnScope: { kind: 'thread' } }),
    1,
    null
  )
  const turnKey = 'legacy:claude:claude-sess-fork-1:turn-lifecycle%3Ap%3Aclaude-sdk%3Atf-1'
  const qKey = 'legacy:claude:claude-sess-fork-1:request%3Ag%3A1%3Arq-1'
  insertItem.run(
    'sess-fork-1',
    'epoch-fork-1',
    turnKey,
    3,
    3,
    1,
    'turn',
    null,
    0,
    'p:claude-sdk:tf-1',
    'p:claude-sdk:tf-1',
    'orca:f-u1',
    null,
    'thread',
    1,
    'completed',
    JSON.stringify({
      itemId: turnKey,
      sequence: 3,
      sequenceIndex: 0,
      revision: 1,
      observedAt: 2100,
      turnScope: { kind: 'thread' },
      body: {
        kind: 'turn',
        turnId: 'p:claude-sdk:tf-1',
        providerTurnId: 'p:claude-sdk:tf-1',
        state: 'completed',
        outcome: 'completed',
        userItemId: 'orca:f-u1',
        startedAt: 2100,
        completedAt: 2500
      }
    }),
    JSON.stringify({ itemId: turnKey, observedAt: 2100, turnScope: { kind: 'thread' } }),
    1,
    null
  )
  insertItem.run(
    'sess-fork-1',
    'epoch-fork-1',
    'claude:claude-sess-fork-1:u-a1',
    4,
    4,
    1,
    'message',
    'assistant',
    0,
    null,
    null,
    null,
    turnKey,
    'turn',
    0,
    null,
    JSON.stringify({
      itemId: 'claude:claude-sess-fork-1:u-a1',
      sequence: 4,
      sequenceIndex: 0,
      revision: 1,
      observedAt: 2400,
      turnScope: { kind: 'turn', turnItemId: turnKey },
      body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'First answer' }] }
    }),
    JSON.stringify({
      itemId: 'claude:claude-sess-fork-1:u-a1',
      observedAt: 2400,
      turnScope: { kind: 'turn', turnItemId: turnKey }
    }),
    1,
    null
  )
  // Pending question inside turn -> must be omitted on fork
  insertItem.run(
    'sess-fork-1',
    'epoch-fork-1',
    qKey,
    5,
    5,
    1,
    'question',
    null,
    0,
    null,
    null,
    null,
    turnKey,
    'turn',
    0,
    'pending',
    JSON.stringify({
      itemId: qKey,
      sequence: 5,
      sequenceIndex: 0,
      revision: 1,
      observedAt: 2450,
      turnScope: { kind: 'turn', turnItemId: turnKey },
      body: {
        kind: 'question',
        requestId: 'rq-1',
        questions: [],
        resolution: { state: 'pending' }
      }
    }),
    null,
    1,
    null
  )
  // Next user prompt after selected assistant message (starts boundary)
  insertItem.run(
    'sess-fork-1',
    'epoch-fork-1',
    'orca:f-u2',
    6,
    6,
    1,
    'message',
    'user',
    1,
    null,
    null,
    null,
    null,
    'thread',
    0,
    null,
    JSON.stringify({
      itemId: 'orca:f-u2',
      sequence: 6,
      sequenceIndex: 0,
      revision: 1,
      observedAt: 3000,
      turnScope: { kind: 'thread' },
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Second question' }] }
    }),
    JSON.stringify({ itemId: 'orca:f-u2', observedAt: 3000, turnScope: { kind: 'thread' } }),
    1,
    null
  )

  db.prepare(
    `INSERT INTO journal_submission_attempts (
      session_id, epoch, message_id, attempt_sequence, attempt_index, current, item_id,
      dispatch_state, ordinal, accepted_sequence, submitted_at, payload_json, facts_json
    ) VALUES
    ('sess-fork-1', 'epoch-fork-1', 'f-u1', 1, 0, 1, 'orca:f-u1', 'accepted', 1, 2, 2000,
     '{"clientMessageId":"f-u1","submittedAt":2000,"dispatchState":"accepted","providerItemId":"claude:claude-sess-fork-1:u-prompt-1","acceptedSequence":2}', '{}'),
    ('sess-fork-1', 'epoch-fork-1', 'f-u2', 1, 0, 1, 'orca:f-u2', 'accepted', 2, 6, 3000,
     '{"clientMessageId":"f-u2","submittedAt":3000,"dispatchState":"accepted","providerItemId":"claude:claude-sess-fork-1:u-prompt-2","acceptedSequence":6}', '{}')`
  ).run()
}

export async function runForkFixtures(sendRpc) {
  const retained = JSON.stringify({
    selected: 'claude:claude-sess-fork-1:u-a1',
    root: 'legacy:claude:claude-sess-fork-1:turn-lifecycle%3Ap%3Aclaude-sdk%3Atf-1',
    identity: { provider: 'claude', sessionId: 'claude-sess-fork-1', uuid: 'u-a1' },
    opener: { provider: 'claude', sessionId: 'claude-sess-fork-1', uuid: 'u-prompt-1' },
    head: 'claude:"claude-sess-fork-1"'
  })
  const prep = await sendRpc({
    kind: 'fork-prepare',
    input: {
      source: {
        sessionId: 'sess-fork-1',
        throughItemId: 'claude:claude-sess-fork-1:u-a1',
        capability: 'checkpoint',
        retained,
        location: FORK_LOCATION,
        submissionsToken: null
      }
    }
  })
  assert.equal(prep.reply.type, 'fork-prepared')
  const preparationId = prep.id

  const steps = [prep.reply]
  let complete = false
  for (let i = 0; i < 32; i += 1) {
    const step = await sendRpc({ kind: 'fork-next', preparationId })
    if (step.reply.type === 'failed') {
      assert.fail(`fork-next failed: ${JSON.stringify(step.reply)}`)
    }
    steps.push(step.reply)
    if (step.reply.result?.kind === 'complete') {
      complete = true
      break
    }
  }
  assert.equal(complete, true, 'fork-next must reach complete')

  // While fork is reserved (before fork-release), non-fork reads fail exclusively.
  const blocked = await sendRpc({ kind: 'import-state', sessionId: 'sess-fork-1' })
  assert.equal(blocked.reply.type, 'failed')
  steps.push(blocked.reply)

  const released = await sendRpc({ kind: 'fork-release', preparationId })
  assert.equal(released.reply.type, 'released')
  steps.push(released.reply)

  // Stale release after release must fail identically.
  const stale = await sendRpc({ kind: 'fork-release', preparationId })
  assert.equal(stale.reply.type, 'failed')
  steps.push(stale.reply)
  return steps
}
