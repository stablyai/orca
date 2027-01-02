import {
  BASE_TIME,
  WORKSPACE_ID,
  createLiveRecord,
  textMessage,
  journal,
  operation,
  moveReceipt
} from './journal-fork-test-harness'
import { isMoveCatchUpRow } from '#shared/agent-session/lifecycle/agent-session-moved-to'
import { queuedCardTurnOptions } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { packChat, readChatChunk, stageChatChunk } from './chat-move-file'
import {
  owedHistoryCatchUp,
  readReplacementCatchUp
} from '../../agent-session-wire/structured-agent-session-replacement-catch-up'
import { mkdtemp, rm, truncate, mkdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { structuredAgentSessionForkBoundary } from '../../agent-session-wire/acquisition/structured-agent-session-fork-boundary'
import { openJournalDomainDatabase } from '../database/journal-domain-database'
import { journalDomainDatabasePath } from '../database/journal-host-database'
import { readJournalDomainForkBoundary } from './journal-domain-fork-reads'
import { JournalForkPreparation } from './journal-fork-preparation'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { SqlAgentSessionJournal } from '../store/journal-sql-store'

const roots: string[] = []
const openJournals: SqlAgentSessionJournal[] = []

afterEach(async () => {
  await Promise.allSettled(openJournals.splice(0).map((journal) => journal.close()))
  await closeTestAgentSessionRecordStores()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

it('paginates fork headers past page 1 with clear floor, a failed send and equal-sequence ties', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-fork-headers-'))
  roots.push(root)
  const store = await openTestAgentSessionRecordStore(root)
  const sessionId = 'chat-headers-src'
  const record = await createLiveRecord(store, sessionId, '1')
  const database = await openTestAgentSessionDatabase(root)
  const source = await SqlAgentSessionJournal.open({
    database,
    identity: {
      sessionId,
      workspaceId: WORKSPACE_ID,
      hostId: 'local',
      agent: 'claude',
      providerHandle: claudeProviderHandle('provider-1', null)
    },
    now: () => BASE_TIME
  })
  openJournals.push(source)
  const epoch = source.physicalCursor().epoch
  await source.close()
  openJournals.pop()
  await closeTestAgentSessionRecordStores()

  const { db } = openJournalDomainDatabase(journalDomainDatabasePath(root))
  try {
    const insert = db.prepare(
      `INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,hidden,context_clear,kind,message_role,payload_json,placement_json)
       VALUES(?,?,?,?,1,?,?,1,0,?,'message',?,?,?)`
    )
    const userPayload = (itemId: string, sequence: number, text: string) =>
      JSON.stringify({
        itemId,
        revision: 1,
        sequence,
        body: textMessage(text),
        observedAt: BASE_TIME
      })
    const assistantPayload = (itemId: string, sequence: number, text: string) =>
      JSON.stringify({
        itemId,
        revision: 1,
        sequence,
        body: {
          kind: 'message',
          role: 'assistant',
          state: 'completed',
          blocks: [{ type: 'text', text }]
        },
        observedAt: BASE_TIME
      })
    const placement = (itemId: string) => JSON.stringify({ itemId, observedAt: BASE_TIME })
    insert.run(
      sessionId,
      epoch,
      'before-clear',
      1,
      1,
      0,
      0,
      'user',
      userPayload('before-clear', 1, 'before'),
      placement('before-clear')
    )
    insert.run(
      sessionId,
      epoch,
      'clear-row',
      2,
      1,
      1,
      1,
      null,
      JSON.stringify({
        itemId: 'clear-row',
        revision: 1,
        sequence: 1,
        body: { kind: 'context-clear' },
        observedAt: BASE_TIME
      }),
      placement('clear-row')
    )
    const expectedIds: string[] = []
    for (let index = 0; index < 70; index++) {
      // Create equal-sequence ties spanning the 64-row header page boundary (indices 62..66).
      const sequence = index >= 62 && index <= 66 ? 65 : index + 2
      const sequenceIndex = index >= 62 && index <= 66 ? index - 62 : 0
      const isLast = index === 69
      const itemId = `orca:msg-${index}`
      expectedIds.push(itemId)
      insert.run(
        sessionId,
        epoch,
        itemId,
        index + 3,
        sequence,
        sequenceIndex,
        0,
        isLast ? 'assistant' : 'user',
        isLast
          ? assistantPayload(itemId, sequence, 'final')
          : userPayload(itemId, sequence, `msg-${index}`),
        placement(itemId)
      )
    }
    const failedId = 'orca:msg-5'
    const insertFailed = db.prepare(
      `INSERT INTO journal_submission_attempts(session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,submitted_at,fingerprint,dispatch_state,payload_json)
       VALUES(?,?,?,1,0,1,?,?,?,?,'rejected',?)`
    )
    for (const [ordinal, [messageId, itemId]] of [
      ['old', 'before-clear'],
      ['msg-5', failedId]
    ].entries()) {
      insertFailed.run(
        sessionId,
        epoch,
        messageId,
        itemId,
        ordinal,
        BASE_TIME,
        messageId,
        JSON.stringify({ clientMessageId: messageId, dispatchState: 'rejected' })
      )
    }
    const lastId = expectedIds.at(-1)!
    const read = readJournalDomainForkBoundary(
      new JournalSqlScope(db, sessionId, epoch),
      lastId,
      undefined,
      false
    )
    const boundary = structuredAgentSessionForkBoundary(read.snapshot, record, lastId, 'portable')
    expect(boundary).not.toBeNull()
    const prep = new JournalForkPreparation(db, {
      source: {
        sessionId,
        throughItemId: lastId,
        capability: 'portable',
        retained: boundary!.retained,
        location: record.location,
        submissionsToken: null
      }
    })
    const emitted: string[] = []
    try {
      for (;;) {
        const step = prep.next()
        if (step.kind === 'page') {
          for (const item of step.items) {
            emitted.push(agentJournalItemKey(item.identity))
          }
        } else if (step.kind === 'complete') {
          expect(step.count).toBe(69)
          break
        }
      }
    } finally {
      prep.close()
    }
    // A message that never reached the agent is left out, as in a chat without a clear.
    expect(emitted).toEqual(expectedIds.filter((id) => id !== failedId))
  } finally {
    db.close()
  }
})

it('SqlAgentSessionJournal persists the right physical epoch across fork install, child writes, reopen, and epoch-replace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-fork-epoch-'))
  roots.push(root)
  const store = await openTestAgentSessionRecordStore(root)
  const database = await openTestAgentSessionDatabase(root)
  const sourceId = 'chat-epoch-src'
  const sourceRecord = await createLiveRecord(store, sourceId, '3')
  const source = await SqlAgentSessionJournal.open({
    database,
    identity: {
      sessionId: sourceId,
      workspaceId: WORKSPACE_ID,
      hostId: 'local',
      agent: 'claude',
      providerHandle: claudeProviderHandle('provider-3', null)
    },
    now: () => BASE_TIME
  })
  openJournals.push(source)
  const assistant = await source.appendItem(
    { provider: 'claude', sessionId: sourceId, uuid: 'reply-1' },
    {
      kind: 'message',
      role: 'assistant',
      state: 'completed',
      blocks: [{ type: 'text', text: 'hello' }]
    },
    {
      fence: sourceRecord.lease.runtimeFence,
      ownerFence: sourceRecord.lease.runtimeFence,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  )

  const stageInto = async (targetId: string, suffix: string) => {
    const targetRecord = await createLiveRecord(store, targetId, suffix)
    const target = await SqlAgentSessionJournal.open({
      database,
      identity: {
        sessionId: targetId,
        workspaceId: WORKSPACE_ID,
        hostId: 'local',
        agent: 'claude',
        providerHandle: claudeProviderHandle(`provider-${suffix}`, null)
      },
      now: () => BASE_TIME
    })
    openJournals.push(target)
    const read = await source.reads.forkBoundary(assistant.itemId, undefined, true)
    const boundary = structuredAgentSessionForkBoundary(
      read.snapshot,
      sourceRecord,
      assistant.itemId,
      'tip'
    )
    const copy = await database.prepareForkCopy({
      source: {
        sessionId: sourceId,
        throughItemId: assistant.itemId,
        capability: 'tip',
        retained: boundary!.retained,
        location: sourceRecord.location,
        submissionsToken: read.submissionsToken
      }
    })
    const installation = await target.stageFork(copy, {
      fence: targetRecord.lease.runtimeFence,
      operationId: `${BASE_TIME}-${suffix.repeat(32)}`,
      fingerprint: `fork-${suffix}`
    })
    const receipt = store.conversationReceipts.forkBoundary(targetId, {
      sessionId: sourceId,
      itemId: assistant.itemId,
      childBoundary: { kind: 'start' }
    })
    return { target, targetRecord, installation, receipt }
  }

  const plain = await stageInto('chat-epoch-plain', '4')
  const plainCommit = await plain.target.write({ kind: 'fork-install' }, () => ({
    receipt: plain.receipt,
    forkInstall: plain.installation
  }))
  const plainEpoch = plainCommit.forkInstalled!.epoch
  expect(plain.target.physicalCursor().epoch).toBe(plainEpoch)
  await plain.target.appendItem(
    { provider: 'claude', sessionId: 'chat-epoch-plain', uuid: 'after-fork-1' },
    {
      kind: 'message',
      role: 'assistant',
      state: 'completed',
      blocks: [{ type: 'text', text: 'after-fork' }]
    },
    {
      fence: plain.targetRecord.lease.runtimeFence,
      ownerFence: plain.targetRecord.lease.runtimeFence,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  )
  await plain.target.close()
  const reopenedPlain = await SqlAgentSessionJournal.open({
    database,
    identity: {
      sessionId: 'chat-epoch-plain',
      workspaceId: WORKSPACE_ID,
      hostId: 'local',
      agent: 'claude',
      providerHandle: claudeProviderHandle('provider-4', null)
    },
    now: () => BASE_TIME
  })
  openJournals.push(reopenedPlain)
  expect(reopenedPlain.physicalCursor().epoch).toBe(plainEpoch)
  const plainHistory = await reopenedPlain.history({ direction: 'tail', limit: 10 })
  expect(plainHistory.result.ok).toBe(true)
  if (plainHistory.result.ok) {
    expect(plainHistory.result.page.items.length).toBe(2)
  }

  const firstMsg = await stageInto('chat-epoch-send', '5')
  const sendCommit = await firstMsg.target.write(
    {
      kind: 'submission',
      input: {
        clientMessageId: 'first-1',
        fence: firstMsg.targetRecord.lease.runtimeFence,
        origin: 'client',
        body: textMessage('follow-up'),
        payloadFingerprint: agentSessionSendBodyFingerprint(
          'chat-epoch-send',
          textMessage('follow-up')
        )
      }
    },
    () => ({ receipt: firstMsg.receipt, forkInstall: firstMsg.installation })
  )
  expect(firstMsg.target.physicalCursor().epoch).toBe(sendCommit.forkInstalled!.epoch)
  expect(await firstMsg.target.reads.submission('first-1')).toBeDefined()

  await reopenedPlain.write({
    kind: 'epoch-replace',
    reason: 'legacy_import',
    fence: plain.targetRecord.lease.runtimeFence,
    items: []
  })
  expect(reopenedPlain.physicalCursor().epoch).toBe(await database.sessionEpoch('chat-epoch-plain'))
  const replacedHistory = await reopenedPlain.history({ direction: 'tail', limit: 10 })
  expect(replacedHistory.result.ok).toBe(true)
  if (replacedHistory.result.ok) {
    expect(replacedHistory.result.page.items.length).toBe(0)
  }
})

it('moves the whole visible history without losing failed sends or publishing a damaged chat', async () => {
  const root = await mkdtemp(join(tmpdir(), 'move-source-'))
  const dest = await mkdtemp(join(tmpdir(), 'move-target-'))
  roots.push(root, dest)
  const sessionId = 'chat-move-source'
  const sourceStore = await openTestAgentSessionRecordStore(root)
  const record = await createLiveRecord(sourceStore, sessionId, '2')
  const source = await journal(root, sessionId)
  const { epoch } = source.physicalCursor()
  const upload = '10000000-0000-0000-0000-000000000001'
  const folder = join('agent-session-attachments', upload)
  const gone = join('agent-session-attachments', '10000000-0000-0000-0000-000000000002', 'lost.png')
  await mkdir(join(root, folder), { recursive: true })
  await writeFile(join(root, folder, 'image.png'), 'pixels')
  const everyField = {
    options: { model: 'sonnet' },
    optionsAgent: 'claude',
    targetSelection: { agent: 'codex', options: { model: 'gpt' }, permissionMode: 'ask' },
    sentAt: BASE_TIME,
    followsChatModel: true,
    deliveryMode: 'steer',
    steerIntoTurnItemId: 'orca:tip',
    steerWithRunningTurnOptions: true,
    recovers: 'failed',
    holdReason: 'provider_switch'
  }
  const blocks = [{ type: 'image-ref' as const, path: join(root, folder, 'image.png') }]
  for (const messageId of ['first', 'next', 'last', 'back']) {
    const body = { ...textMessage(messageId), ...(messageId === 'next' ? { blocks } : {}) }
    await source.queuedMessages.insert({ messageId, body })
    if (messageId === 'first') {
      await source.appendStopEvent({ reason: 'user-stop', turnId: 'tip' }, 1)
    }
  }
  await source.write({ kind: 'queue-reopen', cause: 'restart', fence: 1 })
  await source.close()
  await closeTestAgentSessionRecordStores()
  const goal = {
    objective: 'Ship',
    status: 'active',
    tokenBudget: null,
    tokensUsed: 1,
    timeUsedSeconds: 2,
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME
  }
  const echo = 'claude:source-session:echo'
  const stopped = {
    kind: 'turn',
    turnId: 'tip',
    state: 'interrupted',
    outcome: 'interrupted',
    userItemId: echo
  }
  const visible: [string, Record<string, unknown>][] = [
    ['orca:failed', textMessage('not sent\u2028or delivered\u2029')],
    ['orca:uncertain', textMessage('maybe sent')],
    ['legacy:claude:old:continued-outside%3Atip', { kind: 'status', text: 'Continued elsewhere' }],
    ['orca:goal', { kind: 'status', text: 'Ship', threadGoal: { state: 'set', goal } }],
    [
      'orca:huge',
      {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'tool-result', callId: 'output', output: 'x'.repeat(3500000) }]
      }
    ],
    ['orca:late', { ...stopped, turnId: 'late', userItemId: 'orca:old' }],
    ['orca:asked', textMessage(join(root, gone))],
    ['orca:tip', stopped]
  ]
  const { db } = openJournalDomainDatabase(journalDomainDatabasePath(root))
  try {
    const rows: [string, Record<string, unknown>][] = [
      ['orca:old', textMessage('before')],
      ['orca:clear', { kind: 'status', text: 'Cleared' }],
      ['orca:fork', { kind: 'status', text: 'Forked from', forkedFrom: { sessionId: 'original' } }],
      ...visible
    ]
    for (const [i, [itemId, body]] of rows.entries()) {
      const item = {
        itemId,
        body,
        sequence: i + 1,
        revision: 1,
        observedAt: BASE_TIME,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
      db.prepare(`INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,hidden,context_clear,kind,message_role,payload_json,placement_json)
 VALUES(?,?,?,?,1,?,0,1,0,?,?,?,?,?)`).run(
        sessionId,
        epoch,
        itemId,
        i + 1,
        i + 1,
        Number(i === 1),
        String(body.kind),
        body.role ? String(body.role) : null,
        JSON.stringify(item),
        JSON.stringify({ itemId, observedAt: BASE_TIME })
      )
    }
    for (const [i, [id, state]] of [
      ['failed', 'rejected'],
      ['uncertain', 'unknown']
    ].entries()) {
      const send = {
        clientMessageId: id,
        dispatchState: state,
        fence: 1,
        payloadFingerprint: id,
        providerItemId: null,
        reason: 'offline',
        submittedAt: BASE_TIME,
        resolvedAt: BASE_TIME,
        recovered: true
      }
      db.prepare(`INSERT INTO journal_submission_attempts(session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,submitted_at,fingerprint,dispatch_state,payload_json)
 VALUES(?,?,?, ?,0,1,?,?,?,?,?,?)`).run(
        sessionId,
        epoch,
        id,
        i + 4,
        `orca:${id}`,
        i + 1,
        BASE_TIME,
        id,
        state,
        JSON.stringify(send)
      )
    }
    db.prepare(
      'INSERT INTO journal_item_aliases(session_id,epoch,provider_item_id,item_id) VALUES(?,?,?,?)'
    ).run(sessionId, epoch, echo, 'orca:asked')
    const patch = 'UPDATE journal_queue_cards SET payload_json=json_patch(payload_json,?)'
    db.prepare(`${patch} WHERE message_id='next'`).run(JSON.stringify(everyField))
    const refused = { targetSelection: { agent: 'claude', options: { model: 'gone' } } }
    db.prepare(`${patch},state='returned' WHERE message_id='back'`).run(JSON.stringify(refused))
    db.prepare('UPDATE journal_chat_state SET last_sequence=? WHERE session_id=?').run(
      rows.length,
      sessionId
    )
  } finally {
    db.close()
  }
  const src = await openTestAgentSessionDatabase(root)
  const { file, cleared } = await packChat(src, sessionId, 'machine')
  expect(cleared).toBe(true)
  for (let offset = 0; offset < file.byteLength;) {
    const { data } = await readChatChunk(root, file, offset)
    offset = (await stageChatChunk(dest, file, offset, data)).size
  }
  await closeTestAgentSessionRecordStores()
  const store = await openTestAgentSessionRecordStore(dest)
  const database = await openTestAgentSessionDatabase(dest)
  const movedFrom = { sessionId, installationId: 'machine', label: 'Laptop' }
  const install = async (id: string, input = file, swept = false) => {
    const target = await journal(dest, id)
    openJournals.push(target)
    const move = { file: input, movedFrom }
    const forkInstall = await target.stageMove(move, { ...operation, fence: 1 })
    if (swept) {
      await rm(join(dest, folder), { recursive: true })
    }
    await target.write({ kind: 'fork-install' }, () => ({
      forkInstall,
      receipt: moveReceipt(store, id, record)
    }))
    return target
  }
  const path = join(dest, 'chat-moves', `in-${file.id}`)
  const sent = await readFile(path)
  await database.checkReceivedChat({ path, file, sessionId, installationId: 'machine' })
  await expect(install('chat-move-swept', file, true)).rejects.toThrow('chat_move_invalid_file')
  expect(store.getRecord('chat-move-swept')).toBeFalsy()
  await writeFile(path, sent)
  const target = await install('chat-move-target')
  const picture = join(dest, folder, 'image.png')
  const body = { blocks: [{ type: 'image-ref', path: picture }] }
  const cards = await target.queuedMessages.list()
  expect(cards.map((c) => c.messageId)).toEqual(['first', 'next', 'last', 'back'])
  expect(cards[1]).toMatchObject({ ...everyField, body })
  expect(cards[3]).toMatchObject({ state: 'waiting', holdReason: 'send_failed' })
  const chat = { provider: 'claude', options: { model: 'opus' } }
  expect(queuedCardTurnOptions(cards[3], true, chat)).toEqual({ model: 'opus' })
  expect(await readFile(picture, 'utf8')).toBe('pixels')
  const pauses = async () =>
    (await target.queuedMessages.pauses()).map((pause) => [pause.reason, pause.messageIds])
  expect(await pauses()).toEqual([['restarted', ['first', 'last']]])
  await target.write({ kind: 'queue-resume', onlyRestarted: true, fence: 1 })
  expect(await pauses()).toEqual([['restarted', ['first']]])
  const saved = store.getRecord('chat-move-target')
  expect(saved?.movedFrom).toMatchObject(movedFrom)
  expect(saved?.movedFrom?.through?.sequence).toBe(visible.length + 2)
  expect(owedHistoryCatchUp(saved)?.linkId).toBe('rewind-move-chat-move-target')
  expect((await target.reads.submission('failed'))?.dispatchState).toBe('rejected')
  expect((await target.reads.submission('uncertain'))?.dispatchState).toBe('unknown')
  goal.status = 'paused'
  stopped.userItemId = 'orca:asked'
  const { items } = await target.reads.continuationContext()
  const arrival = { kind: 'status', presentation: 'moved-from', text: 'Moved from Laptop' }
  expect(items.map((i) => [i.itemId, i.body])).toEqual([...visible, ['orca:moved-from', arrival]])
  const again = await packChat(database, 'chat-move-target', 'machine')
  expect(again.file.byteLength).toBeGreaterThan(3500000)
  await expect(install('chat-move-damaged', { ...file, sha256: '0'.repeat(64) })).rejects.toThrow(
    'chat_move_invalid_file'
  )
  await truncate(path, file.byteLength - 8)
  await expect(install('chat-move-cut')).rejects.toThrow('chat_move_invalid_file')
  expect(['chat-move-damaged', 'chat-move-cut'].some((id) => store.getRecord(id))).toBe(false)
})

it('recovers lost move answers, including when the destination moved on and was deleted', async () => {
  const a = await mkdtemp(join(tmpdir(), 'move-a-'))
  const b = await mkdtemp(join(tmpdir(), 'move-b-'))
  const c = await mkdtemp(join(tmpdir(), 'move-c-'))
  roots.push(a, b, c)
  const sessionId = 'original-chat'
  const installationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const targetInstallationId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const targetSessionId = '11111111-1111-4111-8111-111111111111'
  const identity = { sessionId, installationId, targetInstallationId, targetSessionId }
  const cancelled = { ...identity, targetSessionId: '22222222-2222-4222-8222-222222222222' }
  const onward = {
    sessionId: targetSessionId,
    installationId: targetInstallationId,
    targetSessionId: '33333333-3333-4333-8333-333333333333',
    targetInstallationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  }
  const store = openTestAgentSessionRecordStore
  const database = openTestAgentSessionDatabase
  const restart = closeTestAgentSessionRecordStores
  const source = await store(a)
  const record = await createLiveRecord(source, sessionId, '7')
  const chat = await journal(a, sessionId)
  const original = await packChat(await database(a), sessionId, installationId)
  const at = { fence: 1, ownerFence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  await chat.appendItem({ provider: 'claude', sessionId, uuid: 'last' }, textMessage('move me'), at)
  const broke = { kind: 'turn', turnId: 'x', state: 'completed', outcome: 'failure' } as const
  await chat.appendItem({ provider: 'orca', clientMessageId: 'x' }, broke, at)
  await chat.write({ kind: 'queue-resume', fence: 1 })
  await chat.close()
  const copy = await packChat(await database(a), sessionId, installationId)
  const lock = { action: 'lock' as const, identity: cancelled, proof: copy.proof, label: 'B' }
  expect(await source.moveChat(lock)).toBe('changed')
  await source.evictProvenDeadOwner({
    sessionId,
    expectedFence: 1,
    probe: { outcome: 'pid-absent' },
    now: BASE_TIME
  })
  expect(await source.moveChat({ ...lock, proof: original.proof })).toBe('changed')
  const prior = source.requireWritableRecord(sessionId)
  const install = async (from: string, to: string, move: typeof identity, packed: typeof copy) => {
    const { file } = packed
    const { data } = await readChatChunk(from, file, 0)
    await stageChatChunk(to, file, 0, data)
    const target = await store(to)
    const { targetSessionId: id, targetInstallationId: _, ...source } = move
    const dest = await journal(to, id)
    try {
      const forkInstall = await dest.stageMove(
        { file, movedFrom: { ...source, label: 'From' } },
        { ...operation, fence: 1 }
      )
      try {
        await dest.write({ kind: 'fork-install' }, () => ({
          forkInstall,
          receipt: moveReceipt(target, id, record)
        }))
        expect(await dest.queuedMessages.pauses()).toEqual([])
        const { items } = await dest.reads.continuationContext()
        return items.filter(({ body }) => body.kind === 'status').map(({ itemId }) => itemId)
      } catch (error) {
        await dest.abortFork(forkInstall)
        throw error
      }
    } finally {
      await dest.close()
    }
  }
  expect(await source.moveChat(lock)).toBe('locked')
  expect(source.listWorkspaceSessions(record.location).hasUnreadable).toBe(true)
  expect(source.getConversation(sessionId)?.provider).toBe('claude')
  expect(source.getRecord(sessionId)).toBeNull()
  await restart()
  const locked = await store(a)
  expect(locked.chatMove(sessionId)?.cut ?? (await locked.moveChat(lock))).toBe('locked')
  await expect(locked.setConversationName(sessionId, 'late')).rejects.toThrow(
    'execution_owner_reconciling'
  )
  expect(
    await locked.forgetChat({ chatId: sessionId, sessionIds: [sessionId], conversations: () => [] })
  ).toBe(false)
  const first = await store(b)
  expect(await first.moveChat({ action: 'decision', identity: cancelled })).toBe('absent')
  expect(await first.moveChat({ action: 'cancel', identity: cancelled })).toBe('cancelled')
  await restart()
  await expect(install(a, b, cancelled, copy)).rejects.toThrow('chat_move_decided')
  await restart()
  const refused = await store(b)
  expect(await refused.moveChat({ action: 'decision', identity: cancelled })).toBe('cancelled')
  const restored = await store(a)
  expect(await restored.moveChat({ action: 'release', identity: cancelled })).toBe('released')
  expect(restored.getRecord(sessionId)).toEqual(prior)
  await restart()
  const retry = await store(a)
  expect(await retry.moveChat({ action: 'release', identity: cancelled })).toBe('released')
  const cut = { work: { kind: broke.kind, id: 't' }, latestUserItemId: null, clientMessageId: 'c' }
  expect(await retry.moveChat({ ...lock, identity, cut })).toBe('locked')
  for (const other of [cancelled, { ...identity, copy: 1 }]) {
    expect(await retry.moveChat({ action: 'release', identity: other })).toBe('changed')
  }
  await restart()
  expect((await store(a)).chatMove(sessionId)?.cut).toEqual(cut)
  expect(await install(a, b, identity, copy)).toEqual(['orca:moved-from'])
  await restart()
  const middle = await store(b)
  expect(await middle.moveChat({ action: 'cancel', identity })).toBe('arrived')
  expect((await store(a)).getRecord(sessionId)).toBeNull()
  const through = middle.requireWritableRecord(targetSessionId).movedFrom?.through
  expect(through?.sequence).toBe(4)
  const next = await packChat(await database(b), targetSessionId, targetInstallationId)
  expect(await middle.moveChat({ ...lock, identity: onward, label: 'C', proof: next.proof })).toBe(
    'locked'
  )
  const idle = {
    sessionId: targetSessionId,
    location: record.location,
    idleBefore: Number.MAX_SAFE_INTEGER
  }
  expect(await middle.forgetIdleChat(idle, async () => true)).toBe(false)
  expect(await install(b, c, onward, next)).toEqual(['orca:moved-from-again'])
  expect(await middle.moveChat({ action: 'finish', identity: onward })).toBe('moved')
  expect(middle.listWorkspaceSessions(record.location).hasUnreadable).toBe(false)
  expect(
    middle.listRecords('deletion').find((r) => r.sessionId === targetSessionId)?.movedFrom?.through
  ).toEqual(through)
  expect(await middle.forgetIdleChat({ ...idle, idleBefore: 0 }, async () => true)).toBe(false)
  expect(middle.getRecord(targetSessionId)).toBeNull()
  expect(
    await middle.forgetChat({
      chatId: targetSessionId,
      sessionIds: [targetSessionId, 'missing-chat'],
      conversations: () => []
    })
  ).toBe(false)
  expect(middle.getRecord(targetSessionId)).toBeNull()
  expect(
    await middle.forgetChat({
      chatId: targetSessionId,
      sessionIds: [targetSessionId],
      conversations: () => []
    })
  ).toBe(true)
  expect(middle.getConversation(targetSessionId)).toBeNull()
  await restart()
  const deleted = await store(b)
  expect(await deleted.moveChat({ action: 'decision', identity })).toBe('arrived')
  expect(await deleted.moveChat({ action: 'cancel', identity })).toBe('arrived')
  expect(await (await store(a)).moveChat({ action: 'finish', identity })).toBe('moved')
  await restart()
  const finished = await store(a)
  expect(await finished.moveChat({ action: 'finish', identity })).toBe('moved')
  expect(await finished.moveChat({ action: 'release', identity })).toBe('changed')
  expect(finished.getRecord(sessionId)).toBeNull()
  const last = (await store(c)).requireWritableRecord(onward.targetSessionId)
  expect(last.movedFrom?.sessionId).toBe(targetSessionId)
})

it.each([false, true])(
  'keeps a local copy on this computer after a lost reply (cut %s)',
  async (cut) => {
    const root = await mkdtemp(join(tmpdir(), 'move-copy-'))
    roots.push(root)
    const store = await openTestAgentSessionRecordStore(root)
    const sessionId = 'chat-laptop-source'
    const record = await createLiveRecord(store, sessionId, '7')
    const source = await journal(root, sessionId)
    const at = { fence: 1, ownerFence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    await source.appendItem(
      { provider: 'orca', clientMessageId: 'ask' },
      textMessage('keep this'),
      at
    )
    await source.appendItem(
      { provider: 'orca', clientMessageId: 'moved-from' },
      { kind: 'status', presentation: 'moved-from', text: 'Moved from Laptop' },
      at
    )
    if (cut) {
      await source.appendItem(
        { provider: 'orca', clientMessageId: 'tip' },
        {
          kind: 'turn',
          turnId: 'tip',
          state: 'interrupted',
          userItemId: 'orca:ask'
        },
        at
      )
      await source.appendItem(
        { provider: 'orca', clientMessageId: 'stop' },
        { kind: 'status', text: 'Stopped', orcaStop: { cause: 'move' } },
        { ...at, turnScope: { kind: 'turn', turnItemId: 'orca:tip' } }
      )
    }
    await source.close()
    const movedFrom = { sessionId, installationId: 'machine', label: 'Studio' }
    const { file } = await packChat(await openTestAgentSessionDatabase(root), sessionId, 'machine')
    await stageChatChunk(root, file, 0, (await readChatChunk(root, file, 0)).data)
    const id = 'copy-laptop'
    const copy = await journal(root, id)
    openJournals.push(copy)
    const forkInstall = await copy.stageMove(
      { file, movedFrom, localCopy: true },
      { ...operation, fence: 1 }
    )
    await copy.write({ kind: 'fork-install' }, () => ({
      forkInstall,
      receipt: moveReceipt(store, id, record)
    }))
    const saved = store.getRecord(id)
    const owed = owedHistoryCatchUp(saved)!
    const history = await readReplacementCatchUp(copy, {
      ...owed,
      sessionId: id,
      wslDistro: null,
      beforeFence: 2,
      submissionId: 'next'
    })
    expect(
      isMoveCatchUpRow(
        agentJournalItemKey({ provider: 'orca', clientMessageId: history!.clientMessageId })
      )
    ).toBe(false)
    expect.soft(history?.text).toContain('keep this')
    expect.soft(history?.text).not.toContain('moved to this computer')
    expect.soft(await copy.reads.itemBody('orca:moved-from')).toBeFalsy()
    expect.soft(await copy.reads.itemBody('orca:moved-from-again')).toBeFalsy()
    expect(await copy.reads.orcaStopCut()).toEqual(
      cut ? { turnItemId: 'orca:tip', cause: 'move' } : null
    )
  }
)
