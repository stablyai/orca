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
import {
  dropUnreadBotRequests,
  settleBotRequestFailure,
  settleBotRequestTurn
} from '../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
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
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'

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
const CHAT_SESSION = testOrcaSessionId('00000000-0000-4000-8000-00000000c4a7')
const turnOf = (id: string) => codexTurnLifecycleIdentity('chat', id)
const TURN_A = turnOf('turn-a')
const TURN_B = turnOf('turn-b')
const TURN_R = turnOf('turn-r')

let directory = ''
let journalDb: Database
let db: OrchestrationDb
let runId = ''
let now = 1_800_000_000_000
let ordinal = 0

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-bot-chain-settlement-'))
  journalDb = new Database(join(directory, 'journal.sqlite'))
  migrateJournalDomainSchema(journalDb)
  ensureAgentSessionAttachmentClaimTables(journalDb)
  journalDb
    .prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',0,1)`)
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
  setStructuredAgentSessionHost(null)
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

const mail = (id: string, messageId: string): AgentJournalMessageItem => ({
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
})

function send(
  id: string,
  messageId: string,
  scoped: AgentJournalItemIdentity | null,
  answered: { turn: AgentJournalItemIdentity; via: AgentJournalTurnJoin }
): void {
  if (db.getMessageById(messageId)) {
    db.markAsReadAndDelivered([messageId], { kind: 'session', sessionId: 'chat' })
  }
  const body = mail(id, messageId)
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
    providerIdentity: {
      provider: 'codex',
      threadId: 'thread',
      turnId: 'echo',
      ordinal: ordinal++
    },
    answeredInTurn: answered
  })
}

function turn(turnId: string, openerId: string, state: 'running' | 'success' | 'failure'): void {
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
    .prepare('SELECT body FROM messages WHERE to_handle = ? ORDER BY created_at')
    .all(ASKER())
    .map((row) => (row && typeof row === 'object' && 'body' in row ? String(row.body) : ''))

function admitHandoff(opts: {
  subject: string
  from?: string
  to?: string
  fromBotId?: string
  fromBotName?: string
  toBotId?: string
  toBotName?: string
  purpose?: 'handoff' | 'question'
  sendKey?: string
  record?: Partial<BotRequestRecord>
}): string {
  const purpose = opts.purpose ?? 'handoff'
  const fromBotId = opts.fromBotId ?? 'asker'
  const toBotId = opts.toBotId ?? 'helper'
  const record: BotRequestRecord = {
    fromBotId,
    fromBotName: opts.fromBotName ?? 'Asker',
    toBotId,
    toBotName: opts.toBotName ?? 'Helper',
    purpose,
    depth: 1,
    askers: [],
    request: null,
    conversation: null,
    ...opts.record
  }
  const admitted = db.admitBotRequest({
    rootKey: opts.subject,
    ...(opts.sendKey ? { sendKey: opts.sendKey } : {}),
    fromBotId,
    toBotId,
    purpose,
    depth: 1,
    record: JSON.stringify(record),
    message: {
      from: opts.from ?? ASKER(),
      to: opts.to ?? 'orca_session_id:chat',
      subject: opts.subject,
      type: purpose,
      runId
    }
  })
  if (admitted.kind !== 'sent') {
    throw new Error(`not admitted: ${admitted.kind}`)
  }
  return admitted.message.id
}

it('holds an open parent handoff without outcome or mail while a linked child request is open', async () => {
  const parent = admitHandoff({
    subject: 'delegate this',
    record: { askedInConversation: 'slack-dm' }
  })
  send('m1', parent, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'running')
  admitHandoff({
    subject: 'sub-job',
    from: 'orca_session_id:chat',
    to: 'orca_session_id:child-chat',
    fromBotId: 'helper',
    fromBotName: 'Helper',
    toBotId: 'worker-bot',
    toBotName: 'WorkerBot',
    record: { answersRequest: parent }
  })
  turn('turn-a', 'm1', 'success')

  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', { outcome: 'success' })
  expect(db.getBotRequestOutcome(parent)).toBeNull()
  expect(notices()).toEqual([])
})

it('defers bounce while child answer mail awaits delivery, then settles on the next turn end', async () => {
  const parent = admitHandoff({
    subject: 'delegate this',
    record: { askedInConversation: 'slack-dm' }
  })
  send('m1', parent, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'running')
  const child = admitHandoff({
    subject: 'sub-job',
    from: 'orca_session_id:chat',
    to: 'orca_session_id:child-chat',
    fromBotId: 'helper',
    fromBotName: 'Helper',
    toBotId: 'worker-bot',
    toBotName: 'WorkerBot',
    record: { answersRequest: parent }
  })
  turn('turn-a', 'm1', 'success')

  // Child answers and mails the parent before turn-a finishes settling (async race).
  expect(db.recordBotAnswer(child)).toEqual({ posted: false })
  const answerMail = db.insertMessage({
    from: 'orca_session_id:child-chat',
    to: 'orca_session_id:chat',
    subject: 'Re: sub-job',
    body: 'done',
    type: 'status',
    runId
  })
  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', { outcome: 'success' })
  expect(db.getBotRequestOutcome(parent)).toBeNull()
  expect(notices()).toEqual([])

  // Parent wakes on the child's reply, reads it, and ends without answering the original asker.
  send('m2', answerMail.id, null, { turn: TURN_R, via: 'start' })
  turn('turn-r', 'm2', 'success')
  await settleBotRequestTurn(runtime(), 'chat', 'turn-r', { outcome: 'success' })
  expect(db.getBotRequestOutcome(parent)).toBe('unanswered')
  expect(notices()).toEqual([
    expect.stringContaining('Helper ended its turn without answering your handoff')
  ])
})

it('settles a read-but-unanswered child handoff on chat delete, waking and unsuppressing the parent', async () => {
  const parentHandle = `orca_session_id:${CHAT_SESSION}`
  const parentRecord = {
    sessionId: CHAT_SESSION,
    location: { executionHostId: LOCAL_EXECUTION_HOST_ID, workspaceId: 'workspace' },
    providerHandleChain: [],
    lifecycle: { state: 'active' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session reach reads only these store fields on this path
  setStructuredAgentSessionHost({
    deps: {
      store: {
        getConversation: (id: string) => (id === CHAT_SESSION ? parentRecord : null),
        listConversations: () => [parentRecord],
        getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [CHAT_SESSION] })
      }
    }
  } as never)

  const parent = admitHandoff({
    subject: 'delegate this',
    to: parentHandle,
    record: { askedInConversation: 'slack-dm' }
  })
  send('m1', parent, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'running')
  const trackedChild = admitHandoff({
    subject: 'tracked sub-job',
    from: parentHandle,
    to: 'orca_session_id:child-chat',
    fromBotId: 'helper',
    fromBotName: 'Helper',
    toBotId: 'worker-bot',
    toBotName: 'WorkerBot',
    record: { answersRequest: parent }
  })
  // Child chat read the handoff before being deleted.
  db.markAsReadAndDelivered([trackedChild], { kind: 'session', sessionId: 'child-chat' })
  turn('turn-a', 'm1', 'success')

  await settleBotRequestTurn(runtime(), CHAT_SESSION, 'turn-a', { outcome: 'success' })
  expect(db.getBotRequestOutcome(parent)).toBeNull()

  await dropUnreadBotRequests(runtime(), 'worker-bot', 'chat-deleted', 'child-chat')
  expect(db.getBotRequestOutcome(trackedChild)).toBe('dropped')

  // Drop notice wakes the parent chat; while unread in its mailbox, parent bounce is still deferred.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQL selects id and body columns from messages
  const chatNotices = db.db
    .prepare('SELECT id, body FROM messages WHERE to_handle = ? AND read = 0')
    .all(parentHandle) as { id: string; body: string }[]
  expect(chatNotices).toEqual([
    {
      id: expect.any(String),
      body: expect.stringContaining("WorkerBot's chat was deleted before it answered your handoff")
    }
  ])
  await settleBotRequestTurn(runtime(), CHAT_SESSION, 'turn-a', { outcome: 'success' })
  expect(db.getBotRequestOutcome(parent)).toBeNull()

  // Once the drop notice to the parent chat is read and its next turn ends, parent settles.
  send('m2', chatNotices[0]!.id, null, { turn: TURN_R, via: 'start' })
  turn('turn-r', 'm2', 'success')
  await settleBotRequestTurn(runtime(), CHAT_SESSION, 'turn-r', { outcome: 'success' })
  expect(db.getBotRequestOutcome(parent)).toBe('unanswered')
  expect(notices()).toEqual([
    expect.stringContaining('Helper ended its turn without answering your handoff')
  ])
})

it('keeps unread drop wording distinct from read drop wording on chat delete', async () => {
  const unread = admitHandoff({
    subject: 'never read',
    to: 'orca_session_id:child-chat',
    toBotId: 'worker-bot',
    toBotName: 'WorkerBot'
  })
  await dropUnreadBotRequests(runtime(), 'worker-bot', 'chat-deleted', 'child-chat')
  expect(db.getBotRequestOutcome(unread)).toBe('dropped')
  expect(notices()).toEqual([
    expect.stringContaining("WorkerBot's chat was deleted before it read your handoff")
  ])
})

it('leaves a chain child open on soft end, keeps duplicates blocked, allows late answer, and still settles failure or group children', async () => {
  const sendKey = 'turn-1:helper:sub-job'
  const child = admitHandoff({
    subject: 'sub-job',
    sendKey,
    record: { answersRequest: 'msg_parent_1', askedInConversation: 'slack-dm' }
  })
  const groupChild = admitHandoff({
    subject: 'group sub-job',
    record: {
      answersRequest: 'msg_parent_1',
      group: {
        id: 'grp_1',
        rootRequestId: 'msg_root',
        rootSequence: 1,
        sourceSessionId: 'src',
        targetSessionId: 'chat'
      }
    }
  })
  send('m1', child, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'running')
  send('m2', groupChild, TURN_A, { turn: TURN_A, via: 'steer' })
  turn('turn-a', 'm1', 'success')

  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', { outcome: 'success' })
  // Non-group chain child stays fully open; group child keeps passive settlement.
  expect(db.getBotRequestOutcome(child)).toBeNull()
  expect(db.getBotRequestOutcome(groupChild)).toBe('unanswered')
  expect(notices()).toEqual([])
  // Identical re-send stays blocked as a duplicate while open.
  expect(db.botRequestBlocked({ sendKey, purpose: 'handoff' })).toEqual({
    kind: 'duplicate',
    messageId: child
  })
  // Late answer still settles it.
  expect(db.recordBotAnswer(child)).toEqual({ posted: false })
  expect(db.getBotRequestOutcome(child)).toBe('answered')

  // Failure on a chain child still settles and wakes its sender.
  const failedChild = admitHandoff({
    subject: 'failing sub-job',
    record: { answersRequest: 'msg_parent_2' }
  })
  send('m3', failedChild, null, { turn: TURN_B, via: 'start' })
  turn('turn-b', 'm3', 'failure')
  await settleBotRequestFailure(runtime(), {
    sessionId: 'chat',
    agent: 'codex',
    kind: 'turn',
    id: agentJournalItemKey(TURN_B),
    outcome: 'failure',
    read: async () => null
  })
  expect(db.getBotRequestOutcome(failedChild)).toBe('unanswered')
  expect(notices()).toEqual([
    expect.stringContaining("Helper's turn failed with an error. It ended without answering")
  ])
})

it('suppresses only the parent that has a live child when a turn handles two parents', async () => {
  const delegated = admitHandoff({
    subject: 'delegated',
    record: { askedInConversation: 'slack-dm' }
  })
  const undelegated = admitHandoff({
    subject: 'undelegated',
    record: { askedInConversation: 'slack-dm' }
  })
  send('m1', delegated, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'running')
  send('m2', undelegated, TURN_A, { turn: TURN_A, via: 'steer' })
  admitHandoff({
    subject: 'only for delegated',
    from: 'orca_session_id:chat',
    to: 'orca_session_id:child-chat',
    fromBotId: 'helper',
    fromBotName: 'Helper',
    toBotId: 'worker-bot',
    toBotName: 'WorkerBot',
    record: { answersRequest: delegated }
  })
  turn('turn-a', 'm1', 'success')

  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', { outcome: 'success' })
  expect(db.getBotRequestOutcome(delegated)).toBeNull()
  expect(db.getBotRequestOutcome(undelegated)).toBe('unanswered')
  expect(notices()).toHaveLength(1)
})

it('derives parent suppression from SQLite after a simulated restart (fresh OrchestrationDb handle)', async () => {
  const parent = admitHandoff({
    subject: 'survives restart',
    record: { askedInConversation: 'slack-dm' }
  })
  send('m1', parent, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'running')
  admitHandoff({
    subject: 'child survives restart',
    from: 'orca_session_id:chat',
    to: 'orca_session_id:child-chat',
    fromBotId: 'helper',
    fromBotName: 'Helper',
    toBotId: 'worker-bot',
    toBotName: 'WorkerBot',
    record: { answersRequest: parent }
  })
  turn('turn-a', 'm1', 'success')

  // Simulate process restart: close and reopen OrchestrationDb from disk with zero in-memory state.
  db.close()
  db = new OrchestrationDb(join(directory, 'orchestration.db'))

  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', { outcome: 'success' })
  expect(db.getBotRequestOutcome(parent)).toBeNull()
  expect(notices()).toEqual([])
})

it('does not defer parent settlement when an unrelated incoming bot request waits in the mailbox', async () => {
  const parent = admitHandoff({
    subject: 'first handoff',
    record: { askedInConversation: 'slack-dm' }
  })
  send('m1', parent, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'success')

  // Unrelated incoming request Q arrives before turn-a settles; Q will start its own turn and
  // would not fall back to parent, so parent must settle now instead of stranding.
  const unrelated = admitHandoff({
    subject: 'unrelated next handoff',
    record: { askedInConversation: 'slack-dm' }
  })
  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', { outcome: 'success' })
  expect(db.getBotRequestOutcome(parent)).toBe('unanswered')
  expect(db.getBotRequestOutcome(unrelated)).toBeNull()
  expect(notices()).toHaveLength(1)
})

it('does not hold a parent open on a group-scoped handoff child whose soft end settles passively', async () => {
  const parent = admitHandoff({
    subject: 'parent handoff',
    record: { askedInConversation: 'slack-dm' }
  })
  send('m1', parent, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'running')
  admitHandoff({
    subject: 'group child handoff',
    from: 'orca_session_id:chat',
    to: 'orca_session_id:child-chat',
    fromBotId: 'helper',
    fromBotName: 'Helper',
    toBotId: 'worker-bot',
    toBotName: 'WorkerBot',
    record: {
      answersRequest: parent,
      group: {
        id: 'grp_1',
        rootRequestId: 'msg_root',
        rootSequence: 1,
        sourceSessionId: 'chat',
        targetSessionId: 'child-chat'
      }
    }
  })
  turn('turn-a', 'm1', 'success')

  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', { outcome: 'success' })
  expect(db.getBotRequestOutcome(parent)).toBe('unanswered')
})

it('pausing a bot drops unread handoffs but leaves already-read in-flight handoffs open', async () => {
  const unread = admitHandoff({
    subject: 'still unread',
    to: 'orca_session_id:child-chat',
    toBotId: 'worker-bot',
    toBotName: 'WorkerBot'
  })
  const readInFlight = admitHandoff({
    subject: 'already running',
    to: 'orca_session_id:child-chat',
    toBotId: 'worker-bot',
    toBotName: 'WorkerBot'
  })
  db.markAsReadAndDelivered([readInFlight], { kind: 'session', sessionId: 'child-chat' })

  await dropUnreadBotRequests(runtime(), 'worker-bot', 'paused')
  expect(db.getBotRequestOutcome(unread)).toBe('dropped')
  expect(db.getBotRequestOutcome(readInFlight)).toBeNull()
  expect(notices()).toEqual([
    expect.stringContaining('WorkerBot was paused before it read your handoff')
  ])
})

it('drops a read-but-unanswered handoff addressed through a Run when its coordinating chat is deleted', async () => {
  const childChat = testOrcaSessionId('00000000-0000-4000-8000-00000000c11d')
  const childRun = db.createRun({
    objective: 'child run',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: childChat
  })
  const handoff = admitHandoff({
    subject: 'run-routed handoff',
    to: `run:${childRun.id}`,
    toBotId: 'worker-bot',
    toBotName: 'WorkerBot'
  })
  db.markAsReadAndDelivered([handoff], { kind: 'session', sessionId: childChat })

  await dropUnreadBotRequests(runtime(), 'worker-bot', 'chat-deleted', childChat)
  expect(db.getBotRequestOutcome(handoff)).toBe('dropped')
  expect(notices()).toEqual([
    expect.stringContaining("WorkerBot's chat was deleted before it answered your handoff")
  ])
})

it('revisits a held parent on its child wake even after an intervening unrelated request turn', async () => {
  const parent = admitHandoff({
    subject: 'held parent',
    record: { askedInConversation: 'slack-dm' }
  })
  send('m1', parent, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'running')
  const child = admitHandoff({
    subject: 'delegated child',
    from: 'orca_session_id:chat',
    to: 'orca_session_id:child-chat',
    fromBotId: 'helper',
    fromBotName: 'Helper',
    toBotId: 'worker-bot',
    toBotName: 'WorkerBot',
    record: { answersRequest: parent }
  })
  turn('turn-a', 'm1', 'success')
  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', { outcome: 'success' })
  expect(db.getBotRequestOutcome(parent)).toBeNull()

  // Intervening unrelated request Q runs and becomes the newest acting turn.
  const unrelated = admitHandoff({
    subject: 'intervening request',
    record: { askedInConversation: 'slack-dm' }
  })
  send('m2', unrelated, null, { turn: TURN_B, via: 'start' })
  turn('turn-b', 'm2', 'success')
  await settleBotRequestTurn(runtime(), 'chat', 'turn-b', { outcome: 'success' })
  expect(db.getBotRequestOutcome(unrelated)).toBe('unanswered')
  expect(db.getBotRequestOutcome(parent)).toBeNull()

  // Child later answers, waking chat via a reply carrying replyTo = child; turn-r must still revisit parent.
  expect(db.recordBotAnswer(child)).toEqual({ posted: false })
  const wakeReply = db.insertMessage({
    from: 'orca_session_id:child-chat',
    to: 'orca_session_id:chat',
    subject: 'Re: delegated child',
    body: 'done',
    type: 'status',
    replyTo: child,
    threadId: child,
    runId
  })
  send('m3', wakeReply.id, null, { turn: TURN_R, via: 'start' })
  turn('turn-r', 'm3', 'success')
  await settleBotRequestTurn(runtime(), 'chat', 'turn-r', { outcome: 'success' })
  expect(db.getBotRequestOutcome(parent)).toBe('unanswered')
  expect(notices()).toHaveLength(2)
})

it('revisits both a child-woken earlier parent and a deferred acting handoff on the same mail-only turn, without re-deferring the woken parent', async () => {
  const parentA = admitHandoff({
    subject: 'earlier parent A',
    record: { askedInConversation: 'slack-dm' }
  })
  send('m1', parentA, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'running')
  const child = admitHandoff({
    subject: 'child for A',
    from: 'orca_session_id:chat',
    to: 'orca_session_id:child-chat',
    fromBotId: 'helper',
    fromBotName: 'Helper',
    toBotId: 'worker-bot',
    toBotName: 'WorkerBot',
    record: { answersRequest: parentA }
  })
  turn('turn-a', 'm1', 'success')
  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', { outcome: 'success' })
  expect(db.getBotRequestOutcome(parentA)).toBeNull()

  // Request B arrives and ends while child's wake for A is queued, so B defers to the wake turn.
  const requestB = admitHandoff({
    subject: 'acting request B',
    record: { askedInConversation: 'slack-dm' }
  })
  send('m2', requestB, null, { turn: TURN_B, via: 'start' })
  turn('turn-b', 'm2', 'success')
  expect(db.recordBotAnswer(child)).toEqual({ posted: false })
  const wakeForA = db.insertMessage({
    from: 'orca_session_id:child-chat',
    to: 'orca_session_id:chat',
    subject: 'Re: child for A',
    body: 'done',
    type: 'status',
    replyTo: child,
    threadId: child,
    runId
  })
  await settleBotRequestTurn(runtime(), 'chat', 'turn-b', { outcome: 'success' })
  expect(db.getBotRequestOutcome(requestB)).toBeNull()

  // Wake turn reads child's reply while another ordinary follow-up waits: A must settle now (not
  // re-defer and lose its child link), and once the extra follow-up is read, B settles too.
  send('m3', wakeForA.id, null, { turn: TURN_R, via: 'start' })
  turn('turn-r', 'm3', 'success')
  const extraFollowUp = db.insertMessage({
    from: 'orca_session_id:other',
    to: 'orca_session_id:chat',
    subject: 'FYI',
    body: 'note',
    type: 'status',
    runId
  })
  await settleBotRequestTurn(runtime(), 'chat', 'turn-r', { outcome: 'success' })
  expect(db.getBotRequestOutcome(parentA)).toBe('unanswered')
  expect(db.getBotRequestOutcome(requestB)).toBeNull()

  // Clearing the extra follow-up settles B on the same mail-only fallback path.
  db.markAsReadAndDelivered([extraFollowUp.id], { kind: 'session', sessionId: 'chat' })
  await settleBotRequestTurn(runtime(), 'chat', 'turn-r', { outcome: 'success' })
  expect(db.getBotRequestOutcome(requestB)).toBe('unanswered')
})

it('does not drop a later handoff read by a new Run coordinator when an earlier coordinator chat is deleted', async () => {
  const sideChat = testOrcaSessionId('00000000-0000-4000-8000-00000000c11d')
  const homeChat = testOrcaSessionId('00000000-0000-4000-8000-00000000b00b')
  const sharedRun = db.createRun({
    objective: 'handed-over run',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: sideChat
  })
  // Simulate Run handed over to homeChat at an earlier timestamp before homeChat reads a new handoff.
  db.db
    .prepare('UPDATE runs SET coordinator_orca_session_id = ? WHERE id = ?')
    .run(homeChat, sharedRun.id)
  db.db
    .prepare(
      `UPDATE run_coordinator_handles SET first_bound_at = '2026-01-01 00:00:00'
       WHERE run_id = ? AND terminal_handle = ?`
    )
    .run(sharedRun.id, `orca_session_id:${homeChat}`)

  const homeHandoff = admitHandoff({
    subject: 'read by home after handover',
    to: `run:${sharedRun.id}`,
    toBotId: 'worker-bot',
    toBotName: 'WorkerBot'
  })
  db.markAsReadAndDelivered([homeHandoff], { kind: 'session', sessionId: homeChat })

  await dropUnreadBotRequests(runtime(), 'worker-bot', 'chat-deleted', sideChat)
  expect(db.getBotRequestOutcome(homeHandoff)).toBeNull()
  expect(notices()).toEqual([])
})
