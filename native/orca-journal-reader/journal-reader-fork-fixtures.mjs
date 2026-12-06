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

  const turnKey = 'legacy:claude:claude-sess-fork-1:turn-lifecycle%3Ap%3Aclaude-sdk%3Atf-1'
  const turnId = 'p:claude-sdk:tf-1'
  const user = (text) => ({
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }]
  })
  const rows = [
    {
      itemId: 'orca:f-clear',
      observedAt: 1000,
      body: { kind: 'status', text: 'Cleared', contextClear: true },
      turnMarker: 1,
      wireVersion: null,
      keepPlacement: false
    },
    { itemId: 'orca:f-u1', observedAt: 2000, body: user('First question') },
    {
      itemId: turnKey,
      observedAt: 2100,
      body: {
        kind: 'turn',
        turnId,
        providerTurnId: turnId,
        state: 'completed',
        outcome: 'completed',
        userItemId: 'orca:f-u1',
        startedAt: 2100,
        completedAt: 2500
      },
      turnMarker: 1,
      lifecycle: 'completed'
    },
    {
      itemId: 'claude:claude-sess-fork-1:u-a1',
      observedAt: 2400,
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'First answer' }]
      },
      turnItemId: turnKey
    },
    {
      itemId: 'legacy:claude:claude-sess-fork-1:request%3Ag%3A1%3Arq-1',
      observedAt: 2450,
      body: {
        kind: 'question',
        requestId: 'rq-1',
        questions: [],
        resolution: { state: 'pending' }
      },
      turnItemId: turnKey,
      lifecycle: 'pending',
      keepPlacement: false
    },
    { itemId: 'orca:f-u2', observedAt: 3000, body: user('Second question') }
  ]
  for (const [index, row] of rows.entries()) {
    const {
      itemId,
      observedAt,
      body,
      turnItemId = null,
      turnMarker = 0,
      lifecycle = null,
      wireVersion = 1,
      keepPlacement = true
    } = row
    const sequence = index + 1
    const turnScope = turnItemId ? { kind: 'turn', turnItemId } : { kind: 'thread' }
    const placement = { itemId, observedAt, turnScope }
    insertItem.run(
      'sess-fork-1',
      'epoch-fork-1',
      itemId,
      sequence,
      sequence,
      1,
      body.kind,
      body.role ?? null,
      Number(body.role === 'user'),
      body.turnId ?? null,
      body.providerTurnId ?? null,
      body.userItemId ?? null,
      turnItemId,
      turnScope.kind,
      turnMarker,
      lifecycle,
      JSON.stringify({
        itemId,
        sequence,
        sequenceIndex: 0,
        revision: 1,
        observedAt,
        turnScope,
        body
      }),
      keepPlacement ? JSON.stringify(placement) : null,
      wireVersion,
      null
    )
  }
  db.prepare(
    "UPDATE journal_items SET context_clear=1 WHERE session_id='sess-fork-1' AND item_id='orca:f-clear'"
  ).run()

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
