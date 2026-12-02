import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from '../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { applyJournalDomainDispatch } from '../native-chat/agent-session-journal/journal-domain-dispatch'
import { applyJournalDomainItem } from '../native-chat/agent-session-journal/journal-domain-item'
import { readJournalSqlQueue } from '../native-chat/agent-session-journal/journal-sql-queue-read'
import { readJournalDomainTurnAttribution } from '../native-chat/agent-session-journal/journal-domain-turn-attribution'
import { readJournalDomainOperationWindow } from '../native-chat/agent-session-journal/journal-domain-operation-window'
import { JournalSqlScope } from '../native-chat/agent-session-journal/journal-sql-scope'
import type { ResolveDispatchInput } from '../native-chat/agent-session-journal/journal-store-contracts'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { QuestionReconciler } from '../runtime/orchestration/mailbox/questions/question-reconciler'
import { agentQuestionNotices } from '../runtime/rpc/methods/orchestration/messaging/agent-question-notices'
import {
  dropUnreadBotRequests,
  settleBotRequestTurn
} from '../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
import { selectOwnedMail } from '../runtime/orchestration/structured-mail-owner-narrowing'
import { codexTurnLifecycleIdentity } from '../codex/structured/journal/codex-structured-journal-translation-turns'
import { codexProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type * as SessionTabs from './bot-session-tabs'
import type * as ChatSession from './bot-chat-session'
import type { AgentJournalItemIdentity } from '../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalMessageItem,
  AgentJournalTurnJoin
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { BotRequestRecord } from './bot-request-view'

const live = vi.hoisted((): { reads: unknown } => ({ reads: null }))
vi.mock('./bot-session-tabs', async (original) => ({
  ...(await original<typeof SessionTabs>()),
  botOfSession: () => ({ id: 'helper' })
}))
vi.mock('./bot-chat-session', async (original) => ({
  ...(await original<typeof ChatSession>()),
  requireStructuredHost: async () => ({
    journalReads: async () => live.reads,
    conversation: async () => ({
      journal: {
        reads: live.reads,
        readInOrder: (read: (reads: unknown) => unknown) => read(live.reads)
      }
    })
  })
}))

const target = { sessionId: 'chat', epoch: 'epoch' }
const turnOf = (id: string) => codexTurnLifecycleIdentity('chat', id)
const TURN_A = turnOf('turn-a')
const TURN_R = turnOf('turn-r')

let directory = ''
let journalDb: Database
let db: OrchestrationDb
let runId = ''
let now = 1_800_000_000_000
let ordinal = 0

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-bot-request-delegation-hold-'))
  journalDb = new Database(join(directory, 'journal.sqlite'))
  migrateJournalDomainSchema(journalDb)
  ensureAgentSessionAttachmentClaimTables(journalDb)
  journalDb
    .prepare(
      `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
       VALUES('chat','workspace','epoch',0,1)`
    )
    .run()
  const scope = () => new JournalSqlScope(journalDb, 'chat', 'epoch')
  live.reads = {
    turnAttribution: async (turnId: string, through: number) =>
      readJournalDomainTurnAttribution(scope(), turnId, through),
    queue: async (operation: Parameters<typeof readJournalSqlQueue>[1]) =>
      readJournalSqlQueue(scope(), operation),
    operationWindow: async (anchors: Parameters<typeof readJournalDomainOperationWindow>[1]) =>
      readJournalDomainOperationWindow(scope(), anchors)
  }
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
  runId = db.createRun({
    objective: 'asker',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: testOrcaSessionId('00000000-0000-4000-8000-00000000a5c0')
  }).id
})

afterEach(() => {
  journalDb.close()
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

const runtime = () =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settlement reads only these runtime members on this path
  ({
    getOrchestrationDb: () => db,
    bots: { list: () => [] },
    readMachineName: () => 'Receiving computer',
    orchestrationSenderNames: {
      sender: () => ({ name: 'Helper', party: { orcaSessionId: null } })
    },
    getLiveTerminalPaneKey: () => null,
    ensureStructuredAgentSessionHost: async () => {},
    notifyMessageArrived: () => {}
  }) as never

const ASKER = () => `run:${runId}`

function request(
  subject: string,
  purpose: 'handoff' | 'question' = 'handoff',
  overrides: Partial<BotRequestRecord> = {}
): string {
  const record: BotRequestRecord = {
    fromBotId: 'asker',
    fromBotName: 'Asker',
    toBotId: 'helper',
    toBotName: 'Helper',
    purpose,
    depth: 1,
    askers: [],
    request: null,
    conversation: null,
    ...overrides
  }
  const admitted = db.admitBotRequest({
    rootKey: subject,
    fromBotId: 'asker',
    toBotId: 'helper',
    purpose,
    depth: 1,
    record: JSON.stringify(record),
    message: { from: ASKER(), to: 'orca_session_id:chat', subject, type: purpose, runId }
  })
  if (admitted.kind !== 'sent') {
    throw new Error(`not admitted: ${admitted.kind}`)
  }
  return admitted.message.id
}

function outgoingChild(
  subject: string,
  {
    purpose = 'handoff',
    answersRequest,
    from = 'orca_session_id:chat',
    openFromSession = purpose === 'status' ? null : 'chat',
    threadId
  }: {
    purpose?: 'handoff' | 'question' | 'status'
    answersRequest?: string
    from?: string
    openFromSession?: string | null
    threadId?: string
  } = {}
): string {
  const record: BotRequestRecord = {
    fromBotId: 'helper',
    fromBotName: 'Helper',
    toBotId: 'child',
    toBotName: 'Child',
    purpose,
    depth: 2,
    askers: [],
    request: null,
    conversation: null,
    ...(answersRequest ? { answersRequest } : {})
  }
  const admitted = db.admitBotRequest({
    rootKey: subject,
    openFromSession,
    fromBotId: 'helper',
    toBotId: 'child',
    purpose,
    depth: 2,
    record: JSON.stringify(record),
    message: {
      from,
      to: 'orca_session_id:child-chat',
      subject,
      type: purpose,
      ...(threadId ? { threadId } : {})
    }
  })
  if (admitted.kind !== 'sent') {
    throw new Error(`child not admitted: ${admitted.kind}`)
  }
  return admitted.message.id
}

const transaction = <T>(run: () => T): T => {
  journalDb.exec('BEGIN IMMEDIATE')
  try {
    const value = run()
    journalDb.exec('COMMIT')
    return value
  } catch (error) {
    journalDb.exec('ROLLBACK')
    throw error
  }
}

const facts = {
  identity: {
    sessionId: 'chat',
    workspaceId: 'workspace',
    hostId: 'host',
    agent: 'codex' as const,
    providerHandle: codexProviderHandle('thread')
  }
}

function send(
  id: string,
  messageId: string,
  scoped: AgentJournalItemIdentity | null,
  answered: { turn: AgentJournalItemIdentity; via: AgentJournalTurnJoin }
): void {
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: id }],
    from: {
      kind: 'agent',
      senders: [],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'chat',
        dispatchId: null,
        messages: [{ messageId, runId, from: 'asker' }]
      }
    }
  }
  transaction(() =>
    applyJournalDomainSubmission(
      journalDb,
      directory,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId: id,
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint('chat', body),
          fence: 1,
          origin: 'client',
          source: { kind: 'agent' },
          handoverRecorded: true
        }
      },
      facts,
      now++
    )
  )
  const dispatch = (input: ResolveDispatchInput) =>
    transaction(() =>
      applyJournalDomainDispatch(journalDb, target, { kind: 'dispatch', input }, now++)
    )
  dispatch({
    clientMessageId: id,
    fence: 1,
    state: 'pending',
    turnScope: scoped
      ? { kind: 'turn', turnItemId: agentJournalItemKey(scoped) }
      : { kind: 'thread' }
  })
  dispatch({
    clientMessageId: id,
    fence: 1,
    state: 'accepted',
    providerIdentity: { provider: 'codex', threadId: 'thread', turnId: 'echo', ordinal: ordinal++ },
    answeredInTurn: answered
  })
}

function turn(turnId: string, openerId: string, state: 'running' | 'success'): void {
  transaction(() =>
    applyJournalDomainItem(
      journalDb,
      target,
      {
        kind: 'item',
        identity: turnOf(turnId),
        body: {
          kind: 'turn',
          turnId,
          state: state === 'running' ? 'running' : 'completed',
          ...(state === 'running' ? {} : { outcome: state }),
          userItemId: agentJournalSubmissionKey(openerId)
        },
        options: { turnScope: { kind: 'thread' }, fence: 1 }
      },
      now++
    )
  )
}

const notices = (): string[] =>
  db.db
    .prepare('SELECT body FROM messages WHERE to_handle = ? ORDER BY sequence')
    .all(ASKER())
    .map((row) => (row && typeof row === 'object' && 'body' in row ? String(row.body) : ''))

it('holds a parent handoff while a local child bot request is open and settles once its wake turn ends', async () => {
  const parent = request('delegate me')
  send('m1', parent, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'running')
  const child = outgoingChild('child work', { purpose: 'handoff', answersRequest: parent })
  turn('turn-a', 'm1', 'success')

  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', { outcome: 'success' })
  expect(db.getBotRequestOutcome(parent)).toBeNull()
  expect(notices()).toEqual([])

  expect(db.recordBotAnswer(child)).toEqual({ posted: false })
  send('reply', 'child-reply', null, { turn: TURN_R, via: 'start' })
  turn('turn-r', 'reply', 'success')

  await settleBotRequestTurn(runtime(), 'chat', 'turn-r', { outcome: 'success' })
  expect(db.getBotRequestOutcome(parent)).toBe('unanswered')
})

it('does not hold a parent handoff for status mail, an older child, or a downgrade-settled child', async () => {
  const olderChild = outgoingChild('earlier child', { purpose: 'handoff' })
  const parent = request('unrelated drop')
  send('m1', parent, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'running')
  outgoingChild('fyi only', { purpose: 'status' })
  const staleChild = outgoingChild('downgrade-settled', { purpose: 'question' })
  db.db
    .prepare("INSERT INTO bot_request_outcomes (message_id, outcome) VALUES (?, 'answered')")
    .run(staleChild)
  turn('turn-a', 'm1', 'success')

  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', { outcome: 'success' })
  expect(db.getBotRequestOutcome(parent)).toBe('unanswered')
  expect(db.getBotRequestOutcome(olderChild)).toBeNull()
})

it('holds a parent handoff when a fast-settling child already queued its unread reply before the turn ends', async () => {
  const parent = request('fast child')
  send('m1', parent, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'running')
  const child = outgoingChild('quick question', { purpose: 'question', answersRequest: parent })
  db.recordBotAnswer(child)
  const reply = db.insertMessage({
    from: 'orca_session_id:child-chat',
    to: 'orca_session_id:chat',
    subject: 'Re: quick question',
    body: 'done',
    threadId: child
  })
  turn('turn-a', 'm1', 'success')

  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', { outcome: 'success' })
  expect(db.getBotRequestOutcome(parent)).toBeNull()

  db.markAsRead([reply.id], { kind: 'session', sessionId: 'chat' })
  send('wake', reply.id, null, { turn: TURN_R, via: 'start' })
  turn('turn-r', 'wake', 'success')
  await settleBotRequestTurn(runtime(), 'chat', 'turn-r', { outcome: 'success' })
  expect(db.getBotRequestOutcome(parent)).toBe('unanswered')
})

it('wakes the delegating chat when a delegated child handoff ends without replying', async () => {
  const parent = request('upstream handoff')
  const delegated = request('delegated', 'handoff', { answersRequest: parent })
  send('m1', delegated, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'success')

  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', { outcome: 'success' })
  expect(db.getBotRequestOutcome(delegated)).toBe('unanswered')
  expect(notices()).toEqual([
    expect.stringContaining('Helper ended its turn without answering your handoff')
  ])
})

it('holds a parent question in QuestionReconciler while a child is open and reconciles on child withdrawal', async () => {
  const parent = request('ask helper', 'question')
  db.markAsRead([parent], { kind: 'session', sessionId: 'chat' })
  const child = outgoingChild('sub handoff', {
    purpose: 'handoff',
    answersRequest: parent,
    from: ASKER()
  })
  const reconciler = new QuestionReconciler(db, {
    reads: {
      liveSession: (root) => root,
      chatRunning: async () => false,
      chatReceiving: () => null,
      chatHandingOver: () => false,
      terminal: () => null,
      terminalHandingOver: () => false
    },
    notices: (taker, ids) => agentQuestionNotices(runtime(), taker, ids),
    sessionParty: (sessionId) => `session:${sessionId}`,
    terminalParty: () => null
  })
  const quiesce = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setImmediate(resolve))
      await reconciler.settled()
    }
  }
  const stop = reconciler.start()
  try {
    await quiesce()
    expect(db.getBotRequestOutcome(parent)).toBeNull()
    expect(notices()).toEqual([])

    db.markAsReadAndDelivered([child], { kind: 'dropped', why: 'withdrawn' })
    await quiesce()
    expect(db.getBotRequestOutcome(child)).toBe('dropped')
    expect(db.getBotRequestOutcome(parent)).toBe('unanswered')
    expect(notices()).toEqual([
      expect.stringContaining("Child's owner removed your handoff before Child read it"),
      expect.stringContaining('Helper ended its turn without answering your question')
    ])
  } finally {
    stop()
  }
})

it('uses the partial open_from_session index with no table scans past 10k settled requests', () => {
  const insertMsg = db.db.prepare(
    `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, type)
     VALUES (?, ?, 'orca_session_id:chat', 'orca_session_id:child-chat', 'settled', 'handoff')`
  )
  const insertReq = db.db.prepare(
    `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record, open_from_session)
     VALUES (?, ?, 'helper', 'child', 'handoff', 1, '{}', NULL)`
  )
  const insertOut = db.db.prepare(
    `INSERT INTO bot_request_outcomes (message_id, outcome) VALUES (?, 'answered')`
  )
  db.db.exec('BEGIN IMMEDIATE')
  for (let i = 0; i < 10_000; i += 1) {
    const id = `msg_settled_${i}`
    insertMsg.run(id, runId)
    insertReq.run(id, id)
    insertOut.run(id)
  }
  db.db.exec('COMMIT')

  const plan = db.db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT r.open_sequence AS seq
         FROM bot_requests r INDEXED BY idx_bot_requests_open_from_session
         CROSS JOIN messages m ON m.id = r.message_id
         LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
        WHERE r.open_from_session = ?1 AND o.message_id IS NULL
        ORDER BY r.open_sequence DESC LIMIT 1`
    )
    .all('chat')
    .map((row) => String(row.detail))
  expect(plan[0]).toMatch(/SEARCH r USING INDEX idx_bot_requests_open_from_session/)
  expect(plan.some((line) => line.includes('SCAN'))).toBe(false)

  const unreadPlan = db.db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT 1
         FROM messages m INDEXED BY idx_messages_unread_current_inbox
         CROSS JOIN messages req ON req.id = COALESCE(
           CASE
             WHEN json_valid(m.payload) THEN COALESCE(
               json_extract(m.payload, '$.requestId'),
               json_extract(m.payload, '$.botRequestNotice.requestId')
             )
           END,
           m.thread_id
         )
         CROSS JOIN bot_requests br ON br.message_id = req.id
        WHERE m.to_handle = ?1 AND m.read = 0 AND m.delivery_contract = 'current_delivery'
          AND m.sequence > ?2 AND m.type = 'status'
          AND req.from_handle IN (?1) AND req.sequence > ?2
          AND br.purpose IN ('handoff', 'question')
        LIMIT 1`
    )
    .all('orca_session_id:chat', 0)
    .map((row) => String(row.detail))
  expect(unreadPlan[0]).toMatch(/SEARCH m USING INDEX idx_messages_unread_current_inbox/)
  expect(unreadPlan.some((line) => line.includes('idx_thread'))).toBe(false)
  expect(unreadPlan.some((line) => line.includes('SCAN'))).toBe(false)
  expect(db.hasOpenOutgoingLocalBotRequest('chat', 0, true)).toBe(false)
})

it('skips repeated reconciler work when older children settle while a newer child still holds all questions', async () => {
  const parents = Array.from({ length: 40 }, (_, i) => {
    const id = request(`ask ${i}`, 'question')
    db.markAsRead([id], { kind: 'session', sessionId: 'chat' })
    return id
  })
  const children = Array.from({ length: 40 }, (_, i) =>
    outgoingChild(`child ${i}`, { purpose: 'question', answersRequest: parents[0] })
  )
  const newest = outgoingChild('newest child', { purpose: 'question', answersRequest: parents[0] })
  const noticesSpy = vi.fn((taker: string, ids: readonly string[]) =>
    agentQuestionNotices(runtime(), taker, ids)
  )
  const reconciler = new QuestionReconciler(db, {
    reads: {
      liveSession: (root) => root,
      chatRunning: async () => false,
      chatReceiving: () => null,
      chatHandingOver: () => false,
      terminal: () => null,
      terminalHandingOver: () => false
    },
    notices: noticesSpy,
    sessionParty: (sessionId) => `session:${sessionId}`,
    terminalParty: () => null
  })
  const quiesce = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setImmediate(resolve))
      await reconciler.settled()
    }
  }
  const stop = reconciler.start()
  try {
    await quiesce()
    expect(noticesSpy).not.toHaveBeenCalled()
    for (const child of children) {
      db.recordBotAnswer(child)
    }
    await quiesce()
    expect(noticesSpy).not.toHaveBeenCalled()
    expect(db.getBotRequestOutcome(parents[0]!)).toBeNull()

    db.recordBotAnswer(newest)
    await quiesce()
    expect(noticesSpy).toHaveBeenCalledTimes(1)
    expect(parents.every((id) => db.getBotRequestOutcome(id) === 'unanswered')).toBe(true)
  } finally {
    stop()
  }
})

it('heals downgrade-settled open_from_session markers on reopen', () => {
  const dbPath = join(directory, 'reopen.db')
  const first = new OrchestrationDb(dbPath)
  try {
    first.db.exec('BEGIN IMMEDIATE')
    for (let i = 0; i < 500; i += 1) {
      const id = `msg_downgrade_${i}`
      first.db
        .prepare(
          `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, type)
           VALUES (?, 'run_legacy_local', 'orca_session_id:chat', 'orca_session_id:child', 's', 'handoff')`
        )
        .run(id)
      const seq = (
        first.db.prepare('SELECT sequence FROM messages WHERE id = ?').get(id) as {
          sequence: number
        }
      ).sequence
      first.db
        .prepare(
          `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record, open_from_session, open_sequence)
           VALUES (?, ?, 'helper', 'child', 'handoff', 1, '{}', 'chat', ?)`
        )
        .run(id, id, seq)
      first.db
        .prepare("INSERT INTO bot_request_outcomes (message_id, outcome) VALUES (?, 'answered')")
        .run(id)
    }
    first.db.exec('COMMIT')
  } finally {
    first.close()
  }

  const reopened = new OrchestrationDb(dbPath)
  try {
    expect(
      reopened.db
        .prepare('SELECT COUNT(*) AS count FROM bot_requests WHERE open_from_session IS NOT NULL')
        .get()
    ).toEqual({ count: 0 })
    expect(reopened.latestOpenOutgoingLocalBotRequestSequence('chat')).toBeNull()
  } finally {
    reopened.close()
  }
})

it('settles read-but-open handoffs when a helper chat is deleted so upstream parents do not strand', async () => {
  const handoff = db.admitBotRequest({
    rootKey: 'helper-handoff',
    openFromSession: 'asker-chat',
    fromBotId: 'asker',
    toBotId: 'helper',
    purpose: 'handoff',
    depth: 1,
    record: JSON.stringify({
      fromBotId: 'asker',
      fromBotName: 'Asker',
      toBotId: 'helper',
      toBotName: 'Helper',
      purpose: 'handoff',
      depth: 1,
      askers: [],
      request: null,
      conversation: null
    }),
    message: {
      from: ASKER(),
      to: 'orca_session_id:chat',
      subject: 'helper handoff',
      type: 'handoff',
      runId
    }
  })
  if (handoff.kind !== 'sent') {
    throw new Error('not admitted')
  }
  db.markAsRead([handoff.message.id], { kind: 'session', sessionId: 'chat' })
  outgoingChild('sub child', { purpose: 'handoff', answersRequest: handoff.message.id })

  await dropUnreadBotRequests(runtime(), 'helper', 'chat-deleted', 'chat')
  expect(db.getBotRequestOutcome(handoff.message.id)).toBe('dropped')
  expect(db.latestOpenOutgoingLocalBotRequestSequence('chat')).toBeNull()
  expect(notices()).toEqual([expect.stringContaining('deleted')])
})

it('skips older child settlements in QuestionReconciler even when a newer unheld question is also awaiting', async () => {
  const olderParents = Array.from({ length: 30 }, (_, i) => {
    const id = request(`older ${i}`, 'question')
    db.markAsRead([id], { kind: 'session', sessionId: 'chat' })
    return id
  })
  const olderChildren = Array.from({ length: 30 }, (_, i) =>
    outgoingChild(`older child ${i}`, { purpose: 'question', answersRequest: olderParents[0] })
  )
  const newestChild = outgoingChild('newest child', {
    purpose: 'question',
    answersRequest: olderParents[0]
  })
  const newerQuestion = request('newer while running', 'question')
  db.markAsRead([newerQuestion], { kind: 'session', sessionId: 'chat' })

  let running = true
  const noticesSpy = vi.fn((taker: string, ids: readonly string[]) =>
    agentQuestionNotices(runtime(), taker, ids)
  )
  const reconciler = new QuestionReconciler(db, {
    reads: {
      liveSession: (root) => root,
      chatRunning: async () => running,
      chatReceiving: () => null,
      chatHandingOver: () => false,
      terminal: () => null,
      terminalHandingOver: () => false
    },
    notices: noticesSpy,
    sessionParty: (sessionId) => `session:${sessionId}`,
    terminalParty: () => null
  })
  const quiesce = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setImmediate(resolve))
      await reconciler.settled()
    }
  }
  const stop = reconciler.start()
  try {
    await quiesce()
    // Initial pass only prepares the single unheld newer question, not the 30 held older ones.
    expect(noticesSpy).toHaveBeenCalledTimes(1)
    expect(noticesSpy).toHaveBeenCalledWith('session:chat', [newerQuestion])
    noticesSpy.mockClear()

    for (const child of olderChildren) {
      db.recordBotAnswer(child)
    }
    await quiesce()
    expect(noticesSpy).not.toHaveBeenCalled()

    running = false
    db.recordBotAnswer(newestChild)
    await quiesce()
    expect(noticesSpy).toHaveBeenCalledTimes(1)
    expect(olderParents.every((id) => db.getBotRequestOutcome(id) === 'unanswered')).toBe(true)
    expect(db.getBotRequestOutcome(newerQuestion)).toBe('unanswered')
  } finally {
    stop()
  }
})

it('clears outgoing holds on whole-bot deletion and settles Run-addressed handoffs on chat deletion', async () => {
  const chatRun = db.createRun({
    objective: 'helper run',
    coordinatorHandle: 'orca_session_id:chat',
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  }).id
  const runHandoff = db.admitBotRequest({
    rootKey: 'run-handoff',
    openFromSession: 'asker-chat',
    fromBotId: 'asker',
    toBotId: 'helper',
    purpose: 'handoff',
    depth: 1,
    record: JSON.stringify({
      fromBotId: 'asker',
      fromBotName: 'Asker',
      toBotId: 'helper',
      toBotName: 'Helper',
      purpose: 'handoff',
      depth: 1,
      askers: [],
      request: null,
      conversation: null
    }),
    message: { from: ASKER(), to: `run:${chatRun}`, subject: 'run handoff', type: 'handoff', runId }
  })
  if (runHandoff.kind !== 'sent') {
    throw new Error('not admitted')
  }
  db.markAsRead([runHandoff.message.id], { kind: 'session', sessionId: 'chat' })
  await dropUnreadBotRequests(runtime(), 'helper', 'chat-deleted', 'chat')
  expect(db.getBotRequestOutcome(runHandoff.message.id)).toBe('dropped')

  outgoingChild('bot-wide child', { purpose: 'question' })
  expect(db.latestOpenOutgoingLocalBotRequestSequence('chat')).not.toBeNull()
  await dropUnreadBotRequests(runtime(), 'helper', 'deleted')
  expect(db.latestOpenOutgoingLocalBotRequestSequence('chat')).toBeNull()
})

it('keeps listOpenReadBotHandoffs indexed without scanning settled bot_requests', () => {
  const plan = db.db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT r.* FROM bot_requests r INDEXED BY idx_bot_requests_open_from_session
       CROSS JOIN messages m ON m.id = r.message_id
       LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
       WHERE r.open_from_session IS NOT NULL AND r.to_bot_id = ?
         AND r.purpose = 'handoff' AND m.read = 1 AND o.message_id IS NULL`
    )
    .all('helper')
    .map((row) => String(row.detail))
  expect(plan[0]).toMatch(
    /SEARCH r USING INDEX idx_bot_requests_open_from_session|SCAN r USING INDEX idx_bot_requests_open_from_session/
  )
  expect(
    plan.some((line) => /SCAN r(?! USING INDEX idx_bot_requests_open_from_session)/.test(line))
  ).toBe(false)
})

it('retires stopped group child mail in selectOwnedMail and releases the parent question', async () => {
  const parent = request('group parent', 'question')
  db.markAsRead([parent], { kind: 'session', sessionId: 'chat' })
  const child = outgoingChild('group child', { purpose: 'handoff', answersRequest: parent })
  const childMsg = db.getMessageById(child)!

  const selected = selectOwnedMail(
    {
      host: {
        narrowBatch: (_sessionId, msgs) => ({ messages: [], ended: msgs.map((m) => m.id) })
      },
      getMessageWaiters: () => undefined
    },
    {
      db,
      mailboxHandle: childMsg.to_handle,
      sessionId: 'child-chat',
      offerable: () => true,
      reservedTypes: new Set(['heartbeat'])
    }
  )
  expect(selected).toEqual([])
  expect(db.getBotRequestOutcome(child)).toBe('dropped')
  expect(db.latestOpenOutgoingLocalBotRequestSequence('chat')).toBeNull()
})

it('holds a parent handoff when a fast child reply lands in a bound Run mailbox', async () => {
  const coordinatorSession = testOrcaSessionId('00000000-0000-4000-8000-00000000c4a7')
  const coordRun = db.createRun({
    objective: 'coord',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: coordinatorSession
  }).id
  const parent = request('run-mailbox parent')
  const child = outgoingChild('fast run child', {
    purpose: 'question',
    answersRequest: parent,
    from: `run:${coordRun}`,
    openFromSession: coordinatorSession
  })
  db.recordBotAnswer(child)
  db.insertMessage({
    from: 'orca_session_id:child-chat',
    to: `run:${coordRun}`,
    subject: 'Re: fast run child',
    body: 'answered',
    threadId: child,
    payload: JSON.stringify({ requestId: child, botAnswer: { answers: 'your question' } })
  })
  const parentSeq = db.getMessageById(parent)!.sequence
  expect(db.hasOpenOutgoingLocalBotRequest(coordinatorSession, parentSeq, true)).toBe(true)
})
