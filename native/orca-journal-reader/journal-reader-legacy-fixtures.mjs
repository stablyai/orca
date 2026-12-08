import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const HANDLE = { kind: 'claude', sessionId: 'leg-claude-1', leafUuid: null }

function fp(sessionId, body) {
  return createHash('sha256')
    .update(sessionId)
    .update('\0')
    .update(JSON.stringify(body))
    .digest('hex')
}

export function seedLegacyDb(legacyPath, domainPath) {
  const db = new DatabaseSync(legacyPath)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA user_version = 4;
    CREATE TABLE journal_sessions (
      session_id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      epoch TEXT NOT NULL
    );
    CREATE TABLE journal_rows (
      session_id TEXT NOT NULL,
      epoch TEXT NOT NULL,
      seq INTEGER NOT NULL,
      ts INTEGER NOT NULL,
      row_json TEXT NOT NULL,
      PRIMARY KEY (session_id, epoch, seq)
    );
    CREATE TABLE agent_session_records (session_id TEXT PRIMARY KEY, record_json TEXT NOT NULL);
    CREATE TABLE agent_session_operations (operation_key TEXT PRIMARY KEY, row_json TEXT);
    CREATE TABLE agent_session_retired_claim_keys (key_id TEXT PRIMARY KEY, retired_at INTEGER);
    CREATE TABLE agent_session_tabs (tab_id TEXT, session_id TEXT, position INTEGER);
    CREATE TABLE agent_session_store_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE queued_messages (
      session_id TEXT NOT NULL, message_id TEXT NOT NULL, position INTEGER NOT NULL,
      body_json TEXT NOT NULL, fingerprint TEXT NOT NULL, created_at INTEGER NOT NULL,
      host_instance TEXT NOT NULL, state TEXT NOT NULL, hold_reason TEXT,
      returned_reason TEXT, returned_rejection TEXT, settled_at INTEGER,
      settled_by_op TEXT, consumed_as TEXT, carried_from TEXT,
      queued_epoch TEXT, queued_sequence INTEGER, options_json TEXT,
      PRIMARY KEY (session_id, message_id)
    );
    CREATE TABLE journal_outcome_generations (
      generation INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, epoch TEXT NOT NULL
    );
    CREATE TABLE journal_outcome_epochs (
      session_id TEXT PRIMARY KEY, epoch TEXT NOT NULL, generation INTEGER NOT NULL,
      format INTEGER NOT NULL, through_seq INTEGER NOT NULL, prefix_seq INTEGER NOT NULL
    );
    CREATE TABLE journal_outcomes (
      generation INTEGER NOT NULL, seq INTEGER NOT NULL, field TEXT NOT NULL,
      entry_key TEXT NOT NULL, format INTEGER NOT NULL, ordinal TEXT NOT NULL,
      value_json TEXT NOT NULL, deleted INTEGER NOT NULL,
      PRIMARY KEY (generation, seq, field, entry_key)
    );
    CREATE TABLE agent_session_attachment_claims (
      upload_id TEXT NOT NULL, session_id TEXT NOT NULL, claimed_at INTEGER NOT NULL,
      PRIMARY KEY (upload_id, session_id)
    );
  `)

  const insSess = db.prepare('INSERT INTO journal_sessions VALUES (?, ?, ?)')
  const insRow = db.prepare('INSERT INTO journal_rows VALUES (?, ?, ?, ?, ?)')
  const insRec = db.prepare('INSERT INTO agent_session_records VALUES (?, ?)')
  const addRow = (sid, epoch, seq, ts, obj) =>
    insRow.run(sid, epoch, seq, ts, JSON.stringify({ v: 4, epoch, seq, fence: 1, ts, ...obj }))

  // 1. Input-only legacy epoch with submission, dispatch, echo, stop-note, tombstone, queue card
  const b1 = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] }
  const b2 = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'queued one' }] }
  insSess.run('sess-leg-1', 'ws-1', 'ep-1')
  insRec.run(
    'sess-leg-1',
    JSON.stringify({ sessionId: 'sess-leg-1', title: 'Leg 1', updatedAt: 100 })
  )
  addRow('sess-leg-1', 'ep-1', 1, 100, {
    kind: 'epoch',
    reason: 'created',
    providerHandle: HANDLE
  })
  addRow('sess-leg-1', 'ep-1', 2, 110, {
    kind: 'submission',
    clientMessageId: 'sub-1',
    payloadFingerprint: fp('sess-leg-1', b1),
    providerHandle: HANDLE,
    body: b1,
    handoverRecorded: true,
    origin: 'client'
  })
  addRow('sess-leg-1', 'ep-1', 3, 120, {
    kind: 'dispatch',
    clientMessageId: 'sub-1',
    state: 'accepted',
    providerItemId: 'claude:leg-claude-1:u-1',
    reason: null
  })
  addRow('sess-leg-1', 'ep-1', 4, 130, {
    kind: 'item',
    itemId: 'orca:turn-1',
    revision: 1,
    body: { kind: 'turn', turnId: 't-1', state: 'interrupted', outcome: 'interruption' }
  })
  addRow('sess-leg-1', 'ep-1', 5, 140, {
    kind: 'item',
    itemId: 'orca:stop-note:1',
    revision: 1,
    turnScope: { kind: 'turn', turnItemId: 'orca:turn-1' },
    body: {
      kind: 'status',
      tone: 'warning',
      text: 'pending stop',
      failure: { kind: 'cancelUnconfirmed', neverReachedAgent: true }
    }
  })
  addRow('sess-leg-1', 'ep-1', 6, 150, {
    kind: 'queue',
    messageId: 'q-1',
    change: {
      op: 'queued',
      body: b2,
      position: 0,
      queuedAt: { epoch: 'ep-1', sequence: 6 }
    }
  })
  db.prepare(
    `INSERT INTO queued_messages (session_id,message_id,position,body_json,fingerprint,created_at,host_instance,state,queued_epoch,queued_sequence)
     VALUES ('sess-leg-1','q-legacy-1',5,?, ?,200,'h1','waiting','ep-1',6)`
  ).run(JSON.stringify(b2), fp('sess-leg-1', b2))

  // 2. Outcome-backed epoch (marker 6, format 3)
  insSess.run('sess-leg-2', 'ws-1', 'ep-2')
  addRow('sess-leg-2', 'ep-2', 1, 200, {
    kind: 'epoch',
    reason: 'created',
    providerHandle: HANDLE
  })
  insRow.run(
    'sess-leg-2',
    'ep-2',
    2,
    210,
    JSON.stringify({ v: 6, kind: 'outcomes', epoch: 'ep-2', seq: 2, ts: 210 })
  )
  const gen = Number(
    db
      .prepare('INSERT INTO journal_outcome_generations (session_id, epoch) VALUES (?, ?)')
      .run('sess-leg-2', 'ep-2').lastInsertRowid
  )
  db.prepare('INSERT INTO journal_outcome_epochs VALUES (?, ?, ?, 3, 2, 1)').run(
    'sess-leg-2',
    'ep-2',
    gen
  )
  const insOut = db.prepare('INSERT INTO journal_outcomes VALUES (?, ?, ?, ?, 3, ?, ?, 0)')
  const ord = 's0000000000000002:0000000000000000'
  const putScalar = (k, v) => insOut.run(gen, 2, '$', JSON.stringify(k), ord, JSON.stringify(v))
  putScalar('sessionId', 'sess-leg-2')
  putScalar('epoch', 'ep-2')
  putScalar('lastActivityAt', 210)
  putScalar('oldestSequence', 1)
  putScalar('highestFence', 1)
  putScalar('derivedTurnScope', null)
  putScalar('latestAcceptedTurnSequence', 0)
  putScalar('historyOrigin', null)
  putScalar('queue', { revision: 0 })
  putScalar('queuePauseMarks', { latestStop: null, resumedSequence: 0, reopenedSequence: 0 })

  // 3. Empty epoch + attachment claim
  insSess.run('sess-leg-3', 'ws-1', 'ep-3')
  db.prepare("INSERT INTO agent_session_attachment_claims VALUES ('up-1', 'sess-leg-1', 300)").run()

  // Seed matching domain meta so legacy-proof iterates cleanly
  const dom = new DatabaseSync(domainPath)
  dom.exec(`
    CREATE TABLE IF NOT EXISTS pr_check_contexts (
      pr_key TEXT NOT NULL, head_sha TEXT NOT NULL, context TEXT NOT NULL,
      last_state TEXT, last_run_id TEXT, pending_seen INTEGER NOT NULL,
      PRIMARY KEY (pr_key, head_sha, context)
    );
    INSERT INTO agent_session_records VALUES ('sess-leg-1', '{"sessionId":"sess-leg-1","title":"Leg 1","updatedAt":100}');
    INSERT INTO agent_session_store_meta VALUES ('journal.legacy-revision:sess-leg-1', '["ep-1",6,null,null]');
    INSERT INTO agent_session_store_meta VALUES ('journal.legacy-revision:sess-leg-2', '["ep-2",2,1,2]');
    INSERT INTO agent_session_store_meta VALUES ('journal.legacy-revision:sess-leg-3', '["ep-3",0,null,null]');
    INSERT INTO agent_session_store_meta VALUES ('journal.legacy-copy-source:sess-leg-copy', 'sess-leg-1');
  `)
  dom.close()
  db.close()
}

export function seedNewerLegacySession(legacyPath) {
  const db = new DatabaseSync(legacyPath)
  db.prepare("INSERT INTO journal_sessions VALUES ('sess-leg-newer', 'ws-1', 'ep-n')").run()
  db.prepare(
    'INSERT INTO journal_rows VALUES (\'sess-leg-newer\', \'ep-n\', 1, 10, \'{"v":999,"kind":"future"}\')'
  ).run()
  // A known block with an undeclared key, and a queued card with a block tag this build lacks.
  const body = (block) => ({ kind: 'message', role: 'user', blocks: [block] })
  db.prepare("INSERT INTO journal_sessions VALUES ('sess-leg-block', 'ws-1', 'ep-b')").run()
  db.prepare("INSERT INTO journal_rows VALUES ('sess-leg-block', 'ep-b', 1, 10, ?)").run(
    JSON.stringify({
      v: 4,
      epoch: 'ep-b',
      seq: 1,
      fence: 1,
      ts: 10,
      kind: 'item',
      itemId: 'orca:future-key',
      revision: 1,
      body: body({ type: 'text', text: 'hi', futureField: 1 })
    })
  )
  db.prepare(
    `INSERT INTO queued_messages (session_id,message_id,position,body_json,fingerprint,created_at,host_instance,state)
     VALUES ('sess-leg-block','q-future',1,?,'fp',1,'h1','waiting')`
  ).run(JSON.stringify(body({ type: 'future-block' })))
  // The same rule for a body that is not a message.
  db.prepare("INSERT INTO journal_sessions VALUES ('sess-leg-status', 'ws-1', 'ep-s')").run()
  db.prepare("INSERT INTO journal_rows VALUES ('sess-leg-status', 'ep-s', 1, 10, ?)").run(
    JSON.stringify({
      v: 4,
      epoch: 'ep-s',
      seq: 1,
      fence: 1,
      ts: 10,
      kind: 'item',
      itemId: 'orca:future-status',
      revision: 1,
      body: { kind: 'status', text: 'Note', compaction: { futureKey: 1 } }
    })
  )
  for (const [sid, target] of [
    ['sess-leg-target', { agent: 'claude', permissionMode: 'plan' }],
    ['sess-leg-target-extra', { agent: 'claude', extraKey: 'x' }],
    ['sess-leg-unsent', undefined]
  ]) {
    const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'target' }] }
    db.prepare('INSERT INTO journal_sessions VALUES (?, ?, ?)').run(sid, 'ws-1', 'ep-t')
    db.prepare('INSERT INTO agent_session_records VALUES (?, ?)').run(
      sid,
      JSON.stringify({ sessionId: sid, title: sid, updatedAt: 100 })
    )
    const insert = db.prepare('INSERT INTO journal_rows VALUES (?, ?, ?, ?, ?)')
    insert.run(
      sid,
      'ep-t',
      1,
      100,
      JSON.stringify({
        v: 4,
        epoch: 'ep-t',
        seq: 1,
        fence: 1,
        ts: 100,
        kind: 'epoch',
        reason: 'created',
        providerHandle: HANDLE
      })
    )
    insert.run(
      sid,
      'ep-t',
      2,
      110,
      JSON.stringify({
        v: 4,
        epoch: 'ep-t',
        seq: 2,
        fence: 1,
        ts: 110,
        kind: 'submission',
        clientMessageId: 'sub-t',
        payloadFingerprint: fp(sid, body),
        providerHandle: HANDLE,
        body,
        handoverRecorded: true,
        origin: 'client',
        targetSelection: target
      })
    )
    if (sid !== 'sess-leg-unsent') {
      insert.run(
        sid,
        'ep-t',
        3,
        120,
        JSON.stringify({
          v: 4,
          epoch: 'ep-t',
          seq: 3,
          fence: 1,
          ts: 120,
          kind: 'dispatch',
          clientMessageId: 'sub-t',
          state: 'accepted',
          providerItemId: 'claude:t-1',
          reason: null
        })
      )
    }
  }
  db.close()
}

export async function runLegacyFixtures(sendRpc) {
  const out = []

  // Storage measurement: assert exact remainingBytes & totalBytes; check cache hit on sizedAt
  const st1 = (await sendRpc({ kind: 'conversion-storage', sessionId: 'sess-leg-1' })).reply
  assert.equal(st1.type, 'conversion-storage')
  assert.ok(st1.storage.totalBytes > 0 && typeof st1.storage.remainingBytes === 'number')
  const st2 = (
    await sendRpc({
      kind: 'conversion-storage',
      sessionId: 'sess-leg-1',
      sizedAt: st1.storage.sizedAt
    })
  ).reply
  assert.equal(st2.storage.sizedAt, st1.storage.sizedAt)
  assert.equal(st2.storage.remainingBytes, undefined)
  out.push({
    type: st1.type,
    totalBytes: st1.storage.totalBytes,
    remainingBytes: st1.storage.remainingBytes,
    cachedOmitted: st2.storage.remainingBytes === undefined
  })

  // Legacy proof pages (0..8)
  for (let table = 0; table <= 8; table += 1) {
    const cursor = table === 8 ? { table, after: null, check: true } : { table, after: null }
    const { reply } = await sendRpc({ kind: 'legacy-proof', cursor })
    assert.equal(reply.type, 'legacy-proof', `table ${table}: ${JSON.stringify(reply)}`)
    out.push(reply)
  }

  // Legacy compare
  for (const sessionId of ['sess-leg-1', 'sess-leg-3']) {
    const { reply } = await sendRpc({ kind: 'legacy-compare', sessionId })
    assert.equal(reply.type, 'legacy-compare')
    out.push(reply)
  }

  for (const sessionId of ['sess-leg-target', 'sess-leg-target-extra', 'sess-leg-unsent']) {
    const prep = await sendRpc({ kind: 'conversion-prepare', sessionId })
    out.push({
      sessionId,
      prepared: prep.reply.type,
      conversion: prep.reply.conversion ?? null,
      error: prep.reply.error ?? null
    })
    if (prep.reply.conversion) {
      for (;;) {
        const page = await sendRpc({ kind: 'conversion-page', conversionId: prep.id })
        out.push({ sessionId, page: page.reply })
        if (page.reply.page === null || page.reply.type !== 'rows') {
          break
        }
      }
    }
  }

  // Full conversion prepare -> page -> null + early release + copy + empty + missing + newer error
  for (const sessionId of ['sess-leg-1', 'sess-leg-2', 'sess-leg-3', 'sess-leg-copy', 'missing']) {
    const prep = await sendRpc({ kind: 'conversion-prepare', sessionId })
    assert.equal(prep.reply.type, 'prepared', `${sessionId}: ${JSON.stringify(prep.reply)}`)
    out.push({ sessionId, conversion: prep.reply.conversion })
    if (prep.reply.conversion) {
      for (;;) {
        const page = await sendRpc({ kind: 'conversion-page', conversionId: prep.id })
        assert.equal(page.reply.type, 'rows')
        out.push({ sessionId, page: page.reply.page })
        if (page.reply.page === null) {
          break
        }
      }
    }
  }

  const early = await sendRpc({ kind: 'conversion-prepare', sessionId: 'sess-leg-1' })
  assert.equal(early.reply.type, 'prepared')
  const rel = await sendRpc({ kind: 'conversion-release', conversionId: early.id })
  out.push(rel.reply)
  const afterRel = await sendRpc({ kind: 'conversion-page', conversionId: early.id })
  assert.equal(afterRel.reply.type, 'failed')
  out.push(afterRel.reply)

  const newer = await sendRpc({ kind: 'conversion-prepare', sessionId: 'sess-leg-newer' })
  assert.equal(newer.reply.type, 'failed')
  assert.equal(newer.reply.error?.sourceContent, 'journalWrittenByNewerOrca')
  out.push(newer.reply)

  const block = await sendRpc({ kind: 'conversion-prepare', sessionId: 'sess-leg-block' })
  assert.equal(block.reply.error?.sourceContent, 'journalWrittenByNewerOrca')
  out.push(block.reply)

  const status = await sendRpc({ kind: 'conversion-prepare', sessionId: 'sess-leg-status' })
  assert.equal(status.reply.error?.sourceContent, 'journalWrittenByNewerOrca')
  out.push(status.reply)

  return out
}
