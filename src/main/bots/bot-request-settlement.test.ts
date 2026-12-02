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
import { applyJournalDomainQueueCommand } from '../native-chat/agent-session-journal/journal-domain-queue-command'
import { readJournalSqlQueue } from '../native-chat/agent-session-journal/journal-sql-queue-read'
import { readJournalDomainTurnAttribution } from '../native-chat/agent-session-journal/journal-domain-turn-attribution'
import { readJournalDomainOperationWindow } from '../native-chat/agent-session-journal/journal-domain-operation-window'
import { JournalSqlScope } from '../native-chat/agent-session-journal/journal-sql-scope'
import { journalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-status-inputs'
import type { ResolveDispatchInput } from '../native-chat/agent-session-journal/journal-store-contracts'
import { agentSessionFailureWords } from '../../shared/agent-session/failures/agent-session-failure-words'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { stampQuestionTakes } from '../runtime/orchestration/db/messages/mail-taker'
import { recordPeerQuestionOut } from '../runtime/orchestration/federation/peer-mail/peer-questions-out'
import { storePeerReply } from '../runtime/orchestration/federation/peer-mail/peer-reply-store'
import { PeerMailRelayPayload } from '../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { failWorkerStartWithReceipt } from '../runtime/rpc/methods/orchestration/worker/start/worker-start-receipt'
import {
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
  AgentJournalSnapshot,
  AgentJournalTurnJoin
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { BotRequestRecord } from './bot-request-view'
import { TerminalHostCapError } from '../../shared/terminal/pty/lifecycle/terminal-host-cap-refusal'
import { exposeUtcTimestamp } from '../runtime/orchestration/db/utc-timestamp'
import {
  hasOpenBotRequestDelegation,
  linkBotRequestDelegation
} from '../runtime/orchestration/db/bot-requests/bot-request-delegations'
import { startRestingQuestionReconciler } from '../runtime/orchestration/mailbox/questions/question-reconciler.test-fixture'
import { botQuestionNotices } from '../runtime/rpc/methods/orchestration/messaging/bot-question-notices'

// How a request another agent sent ends back at its asker: the chat's real journal says which turn
// answered it, the real orchestration database holds the request and takes the notice. Stubbed:
// only which bot owns the chat and where the host's journal reads come from.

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
// The chat as orchestration records its starts' creator.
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
  directory = mkdtempSync(join(tmpdir(), 'orca-bot-request-settlement-'))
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

/** Another agent's request to this chat (a handoff unless named), admitted as the orchestration
 *  database admits it. */
function request(
  subject: string,
  purpose: 'handoff' | 'question' = 'handoff',
  threadId?: string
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
    conversation: null
  }
  const admitted = db.admitBotRequest({
    rootKey: subject,
    fromBotId: 'asker',
    toBotId: 'helper',
    purpose,
    depth: 1,
    record: JSON.stringify(record),
    message: { from: ASKER(), to: 'orca_session_id:chat', subject, type: purpose, runId, threadId }
  })
  if (admitted.kind !== 'sent') {
    throw new Error(`not admitted: ${admitted.kind}`)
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

/** Mail to the chat noticing `messageId` (a request, or a worker's report when no request). */
const mail = (id: string, messageId: string | string[]): AgentJournalMessageItem => ({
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
      messages: [messageId].flat().map((one) => ({ messageId: one, runId, from: 'asker' }))
    }
  }
})

/** Admitted while `scoped` runs (the host's handover scope), then the provider's verdict on it. */
function send(
  id: string,
  messageId: string,
  scoped: AgentJournalItemIdentity | null,
  answered: { turn: AgentJournalItemIdentity; via: AgentJournalTurnJoin }
): void {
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

/** The provider's turn `turnId` (its row keyed by turnOf), opened by `openerId`. */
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

/** The notices the asker got, by what they said. */
const notices = (): string[] =>
  db.db
    .prepare('SELECT body FROM messages WHERE to_handle = ? ORDER BY created_at')
    .all(ASKER())
    .map((row) => (row && typeof row === 'object' && 'body' in row ? String(row.body) : ''))

const failedTurn = (id: string, kind: 'turn' | 'refused-send' = 'turn') => ({
  sessionId: 'chat',
  agent: 'codex',
  kind,
  id,
  outcome: 'failure' as const,
  read: async () => null
})

it('records passive outcome on the card when a handoff turn ends without a reply, without waking the sender', async () => {
  const r1 = request('first')
  const r2 = request('folded')
  const r3 = request('refused steer')
  send('m1', r1, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'running')
  send('m2', r2, TURN_A, { turn: TURN_A, via: 'steer' })
  // Scoped to A at handover, but the provider ran it as its own turn B.
  send('m3', r3, TURN_A, { turn: TURN_B, via: 'start' })
  turn('turn-a', 'm1', 'success')

  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', { outcome: 'success' })
  expect(notices()).toEqual([])
  expect([r1, r2, r3].map((id) => db.getBotRequestOutcome(id))).toEqual([
    'unanswered',
    'unanswered',
    null
  ])

  turn('turn-b', 'm3', 'success')
  await settleBotRequestTurn(runtime(), 'chat', 'turn-b', { outcome: 'success' })
  expect(notices()).toEqual([])
  expect(db.getBotRequestOutcome(r3)).toBe('unanswered')
})

it.each(['withdrawn', 'failed', 'ended'] as const)(
  'a held parent can settle after its child is %s even after reopening the database',
  async (ending) => {
    const parent = request('original handoff')
    const other = request('unrelated handoff')
    const child = request('delegated handoff', 'handoff', 'msg_shared_thread')
    linkBotRequestDelegation(db, child, { id: parent, taker: `session:${CHAT_SESSION}` })
    send('parent', parent, null, { turn: TURN_A, via: 'start' })
    turn('turn-a', 'parent', 'running')
    send('other', other, TURN_A, { turn: TURN_A, via: 'steer' })
    turn('turn-a', 'parent', 'success')

    await settleBotRequestTurn(runtime(), 'chat', 'turn-a', { outcome: 'success' })
    expect(db.getBotRequestOutcome(parent)).toBeNull()
    expect(db.getBotRequestOutcome(other)).toBe('unanswered')

    if (ending === 'withdrawn') {
      db.markAsReadAndDelivered([child], { kind: 'dropped', why: 'withdrawn' })
    } else {
      send('child', child, null, { turn: TURN_B, via: 'start' })
      turn('turn-b', 'child', ending === 'failed' ? 'failure' : 'success')
      await (ending === 'failed'
        ? settleBotRequestFailure(runtime(), failedTurn(agentJournalItemKey(TURN_B)))
        : settleBotRequestTurn(runtime(), 'chat', 'turn-b', { outcome: 'success' }))
    }
    expect(hasOpenBotRequestDelegation(db, parent)).toBe(false)
    expect(db.getBotRequestOutcome(child)).toBe(ending === 'withdrawn' ? 'dropped' : 'unanswered')
    expect(db.getBotRequestOutcome(parent)).toBeNull()

    // The wake can be gone before Orca records the outcome, even when the parent chat is deleted.
    const returns = db.db
      .prepare('SELECT id FROM messages WHERE thread_id = ? AND id <> ?')
      .all('msg_shared_thread', child)
      .flatMap(({ id }) => (typeof id === 'string' ? [id] : []))
    if (returns.length) {
      db.markAsRead(returns, { kind: 'orca' })
    }
    db.close()
    db = new OrchestrationDb(join(directory, 'orchestration.db'))
    const { reconciler, stop } = startRestingQuestionReconciler(db, (taker, ids) =>
      botQuestionNotices(runtime(), taker, ids)
    )
    try {
      await reconciler.settled()
      expect(db.getBotRequestOutcome(parent)).toBe('unanswered')
    } finally {
      stop()
    }
  }
)

it('tells the asker its request failed when the turn that answered it fails', async () => {
  const r1 = request('first')
  const r2 = request('folded')
  send('m1', r1, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'running')
  send('m2', r2, TURN_A, { turn: TURN_A, via: 'steer' })
  turn('turn-a', 'm1', 'failure')

  await settleBotRequestFailure(runtime(), failedTurn(agentJournalItemKey(TURN_A)))
  expect(notices()).toEqual([
    expect.stringContaining("Helper's turn failed with an error. It ended without answering"),
    expect.stringContaining("Helper's turn failed with an error. It ended without answering")
  ])
})

it('names the host terminal cap when a worker start the failed turn made was refused at it', async () => {
  const r1 = request('review this')
  send('m1', r1, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'running')
  const turnId = agentJournalItemKey(TURN_A)
  // The chat's own worker start, refused at the cap while its turn ran.
  const task = db.createTask({ runId, spec: 'review' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: CHAT_SESSION },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: {}
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a start failed at worktree_create only echoes these into its receipt.
  const echoedOnly = {} as never
  // Refused the way worker-start fails it, so the chat reads what the receipt stored.
  await failWorkerStartWithReceipt({
    runtime: runtime(),
    structuredSession: null,
    db,
    runId,
    taskId: task.id,
    dispatchId: dispatch.id,
    failedStage: 'worktree_create',
    error: new Error(
      `Failed to create the startup terminal for /repo/wt: ${new TerminalHostCapError(256, 256).message}`
    ),
    setup: echoedOnly,
    launch: echoedOnly,
    mode: echoedOnly
  })
  turn('turn-a', 'm1', 'failure')
  // The turn began a second before the start was recorded.
  const created = exposeUtcTimestamp(db.getWorkerDispatch(dispatch.id)!.created_at)!
  const startedAt = Date.parse(created) - 1_000
  const snapshot: AgentJournalSnapshot = {
    sessionId: CHAT_SESSION,
    cursor: { epoch: 'epoch', sequence: 1 },
    items: [
      {
        itemId: turnId,
        revision: 1,
        sequence: 1,
        observedAt: startedAt,
        body: { kind: 'turn', turnId: 'turn-a', state: 'completed', startedAt }
      }
    ],
    submissions: []
  }

  await settleBotRequestFailure(runtime(), {
    ...failedTurn(turnId),
    sessionId: CHAT_SESSION,
    read: async () => snapshot
  })
  // The run's coordinator also got the failed start's own mail.
  expect(notices()).toContainEqual(
    expect.stringContaining(
      "Helper's turn failed: Orca refused the terminal of a worker it started because this host is at its terminal limit (256 of 256 terminals in use)."
    )
  )
})

it('a refused send of agent mail that is no request settles nothing else', async () => {
  const r1 = request('first')
  send('m1', r1, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'success')
  // R1 is still open (its workers ran on); a worker's report to the chat is then refused.
  refuse(
    'report',
    'worker-report',
    agentSessionFailureWords({ kind: 'contextFull' }, { surface: 'rejection' })
  )

  await settleBotRequestFailure(runtime(), refusedSend('report'))
  expect(notices()).toEqual([])
  expect(db.getBotRequestOutcome(r1)).toBeNull()
})

it('a turn whose rows say it answered nothing settles nothing', async () => {
  const r1 = request('first')
  send('m1', r1, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'success')
  // A turn with no opener on record and nothing steered into it.
  turn('turn-r', 'never-sent', 'success')

  await settleBotRequestTurn(runtime(), 'chat', 'turn-r', { outcome: 'success' })
  expect(notices()).toEqual([])
  expect(db.getBotRequestOutcome(r1)).toBeNull()
})

it('a turn woken by a worker report settles the acting turn before it, never one opened since', async () => {
  const r1 = request('first')
  const r2 = request('second')
  send('m1', r1, null, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm1', 'success')
  // A's workers report; that turn ends.
  send('report', 'worker-report', null, { turn: TURN_R, via: 'start' })
  turn('turn-r', 'report', 'success')
  // Before its settlement reads the journal, a new request opens turn B.
  send('m2', r2, null, { turn: TURN_B, via: 'start' })
  turn('turn-b', 'm2', 'running')

  await settleBotRequestTurn(runtime(), 'chat', 'turn-r', { outcome: 'success' })
  expect([r1, r2].map((id) => db.getBotRequestOutcome(id))).toEqual(['unanswered', null])
})

// A send the chat's agent never started for (the M4 stall: every start hung, so Orca stopped it)
// never reached the agent: its request stays open, and its sender hears that once, never "do it
// yourself", so it neither resends it nor takes it over.

const HOST_STOPPED = agentSessionFailureWords({ kind: 'hostStopped' }, { surface: 'rejection' })

function reserveMail(messageId: string, operationId: string, replacing?: string) {
  return db.reserveStructuredMailSend(
    {
      mailbox_handle: 'orca_session_id:chat',
      message_id: messageId,
      session_id: 'chat',
      operation_id: operationId,
      minted_at_ms: now++
    },
    replacing
  )
}

/** Mail admitted to the chat, then refused with `rejection`; handed to the provider first only
 *  when `handedOver`. */
function refuse(
  id: string,
  messageId: string | string[],
  rejection: typeof HOST_STOPPED,
  {
    handedOver = false,
    card,
    legacy = false
  }: { handedOver?: boolean; card?: string; legacy?: boolean } = {}
): void {
  const body = mail(card ?? id, messageId)
  for (const message of [messageId].flat()) {
    if (db.getBotRequest(message) && db.getStructuredMailSendsForMessages([message]).length === 0) {
      reserveMail(message, card ?? id)
    }
  }
  if (card) {
    transaction(() =>
      applyJournalDomainQueueCommand(
        journalDb,
        directory,
        target,
        {
          kind: 'queue-insert',
          input: { messageId: card, body }
        },
        now++
      )
    )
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
          ...(card ? { queuedMessageId: card } : {}),
          // A host before handover tracking wrote no handoverRecorded.
          ...(legacy ? {} : { handoverRecorded: true })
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
  if (handedOver) {
    dispatch({ clientMessageId: id, fence: 1, state: 'pending', turnScope: { kind: 'thread' } })
  }
  dispatch({
    clientMessageId: id,
    fence: 1,
    state: 'rejected',
    ...rejection
  })
}

/** The refused send's failure event, reading the chat's own journal rows for it. */
const refusedSend = (id: string) => ({
  ...failedTurn(agentJournalSubmissionKey(id), 'refused-send'),
  read: async (): Promise<AgentJournalSnapshot> => {
    const submission = journalDomainSubmission(new JournalSqlScope(journalDb, 'chat', 'epoch'), id)
    return {
      sessionId: 'chat',
      cursor: { epoch: 'epoch', sequence: 1 },
      items: [],
      submissions: submission ? [submission] : []
    }
  }
})

/** The asker's mail with its thread, so a pending word is seen to name no thread. */
const askerMail = (): { body: string; thread: unknown }[] =>
  db.db
    .prepare('SELECT body, thread_id FROM messages WHERE to_handle = ? ORDER BY sequence')
    .all(ASKER())
    .map((row) => ({ body: String(row.body), thread: row.thread_id }))

it("tells a question's asker once, without ending it, when its chat never started for it", async () => {
  const r1 = request('review this', 'question')
  refuse('m1', r1, HOST_STOPPED)

  await settleBotRequestFailure(runtime(), refusedSend('m1'))
  await settleBotRequestFailure(runtime(), refusedSend('m1'))
  const told = askerMail()
  expect(told).toHaveLength(1)
  expect(told[0]).toEqual({
    body: expect.stringContaining(`Helper's chat didn't hand your`),
    thread: null
  })
  expect(told[0]?.body).toContain(r1)
  expect(told[0]?.body).toContain(
    "If that reason tells you to send it or try again, don't: Orca hands it over on that chat's next turn that starts."
  )
  expect(db.getBotRequestOutcome(r1)).toBeNull()
  // Still unread, so the chat's next turn that starts hands it over.
  expect(db.getMessageById(r1)?.read).toBe(0)
})

it("never tells a handoff's asker to take it over when its chat's hung start was stopped", async () => {
  const r1 = request('fix this')
  refuse('m1', r1, HOST_STOPPED)

  await settleBotRequestFailure(runtime(), refusedSend('m1'))
  expect(notices()).toEqual([expect.stringContaining(`Helper's chat didn't hand your`)])
  expect(notices()[0]).not.toContain('do it yourself')
  expect(db.getBotRequestOutcome(r1)).toBeNull()
})

it('two successive never-started sends carrying the same request tell its asker once', async () => {
  const r1 = request('fix this')
  refuse('m1', r1, HOST_STOPPED)
  await settleBotRequestFailure(runtime(), refusedSend('m1'))
  expect(askerMail()).toHaveLength(1)

  expect(reserveMail(r1, 'm2', 'm1')).toBe(true)
  refuse('m2', r1, agentSessionFailureWords({ kind: 'startFailed' }, { surface: 'rejection' }))
  await settleBotRequestFailure(runtime(), refusedSend('m2'))

  expect(askerMail()).toHaveLength(1)
  expect(db.getBotRequestOutcome(r1)).toBeNull()
})

it('says a never-started send waits as a Retry card when its card took it back', async () => {
  const r1 = request('fix this')
  refuse('m1', r1, HOST_STOPPED, { card: 'card-1' })

  await settleBotRequestFailure(runtime(), refusedSend('m1'))
  expect(notices()).toEqual([expect.stringContaining('waits as a Retry card in that chat')])
  expect(db.getBotRequestOutcome(r1)).toBeNull()
})

it('a hung start Orca stopped after the send was handed over still ends the handoff as it did', async () => {
  const r1 = request('fix this')
  refuse('m1', r1, HOST_STOPPED, { handedOver: true })

  await settleBotRequestFailure(runtime(), refusedSend('m1'))
  expect(notices()).toEqual([expect.stringContaining('do it yourself')])
  expect(db.getBotRequestOutcome(r1)).toBe('unanswered')
})

it('a refusal that is not a start failure still ends the handoff as it did', async () => {
  const r1 = request('fix this')
  refuse('m1', r1, agentSessionFailureWords({ kind: 'contextFull' }, { surface: 'rejection' }))

  await settleBotRequestFailure(runtime(), refusedSend('m1'))
  expect(notices()).toEqual([expect.stringContaining('do it yourself')])
  expect(db.getBotRequestOutcome(r1)).toBe('unanswered')
})

it('a late answer after the pending word still settles the request, and no second word follows', async () => {
  const r1 = request('review this', 'question')
  refuse('m1', r1, HOST_STOPPED)
  await settleBotRequestFailure(runtime(), refusedSend('m1'))

  // The chat's next turn starts, takes the request again under a new send, and answers it.
  expect(db.recordBotAnswer(r1)).toEqual({ posted: false })
  expect(db.getBotRequestOutcome(r1)).toBe('answered')
  // A second start failure (an older send's) says nothing more.
  refuse('m2', r1, HOST_STOPPED)
  await settleBotRequestFailure(runtime(), refusedSend('m2'))
  expect(askerMail()).toHaveLength(1)
})

it('a send refused by any start failure before handover gets the pending word', async () => {
  for (const kind of ['startFailed', 'providerStartFailed', 'notSignedIn'] as const) {
    const r1 = request(`fix ${kind}`)
    refuse(`m-${kind}`, r1, agentSessionFailureWords({ kind }, { surface: 'rejection' }))
    await settleBotRequestFailure(runtime(), refusedSend(`m-${kind}`))
    expect(db.getBotRequestOutcome(r1)).toBeNull()
  }
  expect(notices()).toEqual(
    Array.from({ length: 3 }, () => expect.stringContaining(`Helper's chat didn't hand your`))
  )
  const { reason } = agentSessionFailureWords({ kind: 'notSignedIn' }, { surface: 'rejection' })
  expect(notices()[2]).toContain(`(${reason})`)
})

it.each(['providerExited', 'hostFault'] as const)(
  'a %s refusal before handover keeps the handoff open, since its mail still holds it',
  async (kind) => {
    const r1 = request(`fix ${kind}`)
    refuse('m1', r1, agentSessionFailureWords({ kind }, { surface: 'rejection' }))

    await settleBotRequestFailure(runtime(), refusedSend('m1'))
    expect(notices()).toEqual([expect.stringContaining(`Helper's chat didn't hand your`)])
    expect(db.getBotRequestOutcome(r1)).toBeNull()
  }
)

it('a refusal a host wrote before handover tracking still ends the handoff as it did', async () => {
  const r1 = request('fix this')
  refuse('m1', r1, HOST_STOPPED, { legacy: true })

  await settleBotRequestFailure(runtime(), refusedSend('m1'))
  expect(notices()).toEqual([expect.stringContaining('do it yourself')])
  expect(db.getBotRequestOutcome(r1)).toBe('unanswered')
})

it('a refused send whose journal rows cannot be read tells no one to take it over', async () => {
  const r1 = request('fix this')
  refuse('m1', r1, HOST_STOPPED, { handedOver: true })

  await settleBotRequestFailure(runtime(), {
    ...failedTurn(agentJournalSubmissionKey('m1'), 'refused-send'),
    read: async () => null
  })
  expect(notices()).toEqual([])
  expect(db.getBotRequestOutcome(r1)).toBeNull()
})

it.each(['missing', 'unrecorded', 'mismatched', 'foreign'])(
  'a refused send with %s submission evidence settles no handoff',
  async (caseName) => {
    const id = request('fix this')
    refuse('m1', id, HOST_STOPPED)
    refuse('m2', id, HOST_STOPPED)
    const failure = refusedSend('m1')
    const snapshot = await (caseName === 'foreign' ? failure : refusedSend('m2')).read()
    await settleBotRequestFailure(runtime(), {
      ...failure,
      read: async () =>
        caseName === 'unrecorded'
          ? undefined
          : {
              ...snapshot,
              sessionId: caseName === 'foreign' ? 'other-chat' : snapshot.sessionId,
              submissions: caseName === 'missing' ? [] : snapshot.submissions
            }
    })
    expect(askerMail()).toEqual([])
    expect(db.getBotRequestOutcome(id)).toBeNull()
  }
)

it.each([
  { kind: 'dropped', why: 'paused' },
  { kind: 'dropped', why: 'new-chat' },
  { kind: 'session', sessionId: 'chat' }
] as const)('skips a failed attempt once an unread question is taken by $kind', async (taker) => {
  const id = request('fix this', 'question')
  refuse('m1', id, HOST_STOPPED)
  stampQuestionTakes(db, [id], taker)

  await settleBotRequestFailure(runtime(), refusedSend('m1'))
  expect(db.getMessageById(id)?.read).toBe(0)
  expect(askerMail()).toEqual([])
})

it('skips an old failure after its mailbox reserves a later delivery', async () => {
  const id = request('fix this')
  refuse('m1', id, HOST_STOPPED)
  const failure = refusedSend('m1')
  const snapshot = await failure.read()

  await settleBotRequestFailure(runtime(), {
    ...failure,
    read: async () => {
      expect(reserveMail(id, 'm2', 'm1')).toBe(true)
      return snapshot
    }
  })
  expect(askerMail()).toEqual([])
  refuse('m2', id, HOST_STOPPED, { card: 'm2' })
  await settleBotRequestFailure(runtime(), refusedSend('m2'))
  expect(notices()).toEqual([expect.stringContaining('waits as a Retry card')])
})

it('skips an old mailbox failure after a rerouted request is delivered as a pointer', async () => {
  const id = request('fix this')
  refuse('m1', id, HOST_STOPPED)
  const mailbox = 'orca_session_id:next-chat'
  db.db.prepare('UPDATE messages SET to_handle = ? WHERE id = ?').run(mailbox, id)
  const attempt = {
    mailbox_handle: mailbox,
    message_id: id,
    session_id: 'next-chat',
    operation_id: 'm2',
    minted_at_ms: now++
  }
  expect(db.reserveStructuredMailSend(attempt)).toBe(true)
  expect(db.retireStructuredMailSend(attempt, { read: false, taker: null })).toBe(true)

  await settleBotRequestFailure(runtime(), refusedSend('m1'))
  expect(db.getMessageById(id)?.read).toBe(0)
  expect(askerMail()).toEqual([])
})

it('skips a never-started failure after its card is retried', async () => {
  const id = request('fix this')
  refuse('m1', id, HOST_STOPPED, { card: 'card-1' })
  const failure = refusedSend('m1')
  const snapshot = await failure.read()

  await settleBotRequestFailure(runtime(), {
    ...failure,
    read: async () => {
      refuse('m2', id, HOST_STOPPED, { card: 'card-1' })
      return snapshot
    }
  })
  expect(askerMail()).toEqual([])
  await settleBotRequestFailure(runtime(), refusedSend('m2'))
  expect(notices()).toEqual([expect.stringContaining('waits as a Retry card')])
})

it('relays a pending notice as plain mail and keeps the question open on its home computer', async () => {
  const home = new OrchestrationDb(':memory:')
  try {
    const conversation = home.openHomePeerMailConversation({
      environmentId: 'env_helper',
      peerFingerprint: 'helper-fingerprint',
      localParty: 'term_asker',
      localPaneKey: null
    })
    const conversationId = conversation.conversation_id
    const id = request('review this', 'question')
    db.linkPeerMailMessage({
      conversationId,
      peerFingerprint: 'asker-fingerprint',
      messageId: id,
      senderLabel: 'Asker on Asking computer'
    })
    recordPeerQuestionOut(home, {
      messageId: id,
      conversationId,
      environmentId: 'env_helper',
      peerFingerprint: 'helper-fingerprint',
      asker: 'term_asker',
      threadId: id
    })
    refuse('m1', id, HOST_STOPPED)

    await settleBotRequestFailure(runtime(), refusedSend('m1'))
    const relayed = db.listFederationRelay({
      dispatchId: conversationId,
      direction: 'to_home',
      afterSequence: 0
    })
    expect(relayed).toHaveLength(1)
    const relay = relayed[0]!
    expect(relay.kind).toBe('peer_mail')
    const payload = PeerMailRelayPayload.parse(JSON.parse(relay.payload))
    expect(payload.threadId).toBeNull()
    expect(payload).not.toHaveProperty('replyTo')
    expect(payload).not.toHaveProperty('notice')
    const stored = storePeerReply(runtime(), home, conversation, relay.message_id, payload)
    expect(stored?.thread_id).toBeNull()
    expect(stored?.body).toContain(`Helper's chat didn't hand your question ${id}`)
    expect(
      home.db.prepare('SELECT awaiting FROM peer_questions_out WHERE message_id = ?').get(id)
    ).toEqual({ awaiting: 1 })
  } finally {
    home.close()
  }
})

const UNVERIFIED_ASKER = `orca_session_id:${testOrcaSessionId('00000000-0000-4000-8000-0000000000a3')}`
const fromUnverified = (id: string): void => {
  db.db.prepare('UPDATE messages SET from_handle = ? WHERE id = ?').run(UNVERIFIED_ASKER, id)
}

it('an unverified sender among several requests in one send keeps no other sender from its word', async () => {
  const r1 = request('from a chat', 'question')
  const r2 = request('from the run', 'question')
  fromUnverified(r1)
  refuse('m1', [r1, r2], HOST_STOPPED, { card: 'card-1' })

  await settleBotRequestFailure(runtime(), refusedSend('m1'))
  expect(askerMail()).toEqual([{ body: expect.stringContaining(r2), thread: null }])
  expect(askerMail()[0]?.body).toContain('Retry card')
  // The unverified one is left open, neither claimed nor ended.
  expect(
    db.db.prepare('SELECT 1 FROM bot_request_pending_notices WHERE message_id = ?').get(r1)
  ).toBeUndefined()
  expect([r1, r2].map((id) => db.getBotRequestOutcome(id))).toEqual([null, null])
})
