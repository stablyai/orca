import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../../native-chat/agent-session-journal/database/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainSubmission } from '../../native-chat/agent-session-journal/journal-domain-submission-admission'
import { applyJournalDomainDispatch } from '../../native-chat/agent-session-journal/dispatch/journal-domain-dispatch'
import { applyJournalDomainItem } from '../../native-chat/agent-session-journal/items/journal-domain-item'
import { readJournalDomainTurnAttribution } from '../../native-chat/agent-session-journal/chat-reads/journal-domain-turn-attribution'
import { readJournalDomainOperationWindow } from '../../native-chat/agent-session-journal/operation-window/journal-domain-operation-window'
import { readJournalSqlInput } from '../../native-chat/agent-session-journal/input-order/journal-sql-input-reads'
import type { JournalInputRead } from '../../native-chat/agent-session-journal/input-order/journal-input-reads'
import { JournalSqlScope } from '../../native-chat/agent-session-journal/chat-reads/journal-sql-scope'
import type { ResolveDispatchInput } from '../../native-chat/agent-session-journal/journal-store-contracts'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  settleBotRequestFailure,
  settleBotRequestTurn
} from '../../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
import { answersRequest } from '../../runtime/rpc/methods/orchestration/messaging/bot-request-record'
import { readBotTurn } from '../../runtime/rpc/methods/orchestration/messaging/bot-turn-read'
import { hasDeliverableFollowUpMail } from '../../runtime/orchestration/mailbox/questions/question-reconcile'
import { codexTurnLifecycleIdentity } from '../../codex/structured/journal/codex-structured-journal-translation-turns'
import { codexProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type * as SessionTabs from '../bot-session-tabs'
import type * as ChatSession from '../bot-chat-session'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { BotRequestRecord } from './bot-request-view'
import { turnActsForOwner } from '../access/bot-request-asker'
import { handOverReplacedBotChatRuns } from '../bot-chat-replacement'

// When an answered handoff's work ends (bot_request_outcomes.ended_at), on the chat's real journal
// and orchestration database. Stubbed: which bot owns the chat and where its journal reads come from.

const live = vi.hoisted((): { reads: unknown } => ({ reads: null }))
vi.mock('../bot-session-tabs', async (original) => ({
  ...(await original<typeof SessionTabs>()),
  botOfSession: () => ({ id: 'helper' })
}))
// The host has no `agentRunning`: a process attached between turns says nothing of a turn running.
vi.mock('../bot-chat-session', async (original) => ({
  ...(await original<typeof ChatSession>()),
  requireStructuredHost: async () => ({ journalReads: async () => live.reads })
}))

const target = { sessionId: 'chat', epoch: 'epoch' }
const MAILBOX = 'orca_session_id:chat'
const turnOf = (id: string) => codexTurnLifecycleIdentity('chat', id)
const SUCCESS = { outcome: 'success' } as const

let directory = ''
let journalDb: Database
let db: OrchestrationDb
let runId = ''
let now = 1_800_000_000_000
let ordinal = 0
/** Runs once inside the next settlement's attribution read, before it reads. */
let duringAttribution: (() => void) | null = null

const scope = () => new JournalSqlScope(journalDb, 'chat', 'epoch')
const input = vi.fn(async (operation: JournalInputRead) => readJournalSqlInput(scope(), operation))

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-bot-handoff-end-'))
  journalDb = new Database(join(directory, 'journal.sqlite'))
  migrateJournalDomainSchema(journalDb)
  ensureAgentSessionAttachmentClaimTables(journalDb)
  journalDb
    .prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',0,1)`)
    .run()
  duringAttribution = null
  input.mockClear()
  live.reads = {
    turnAttribution: async (turnId: string, through: number) => {
      const run = duringAttribution
      duringAttribution = null
      run?.()
      return readJournalDomainTurnAttribution(scope(), turnId, through)
    },
    operationWindow: async (anchors: Parameters<typeof readJournalDomainOperationWindow>[1]) =>
      readJournalDomainOperationWindow(scope(), anchors),
    input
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
    getExistingOrchestrationDb: () => db,
    bots: { list: () => [] },
    readMachineName: () => 'Receiving computer',
    orchestrationSenderNames: {
      sender: () => ({ name: 'Helper', party: { orcaSessionId: null } })
    },
    getLiveTerminalPaneKey: () => null,
    ensureStructuredAgentSessionHost: async () => {},
    getExternalConversationSeam: () => null,
    notifyMessageArrived: () => {}
  }) as never

/** Another bot's handoff to this chat, admitted as the orchestration database admits it. */
function request(
  subject: string,
  to = MAILBOX,
  {
    fromBotId = 'asker',
    from = `run:${runId}`,
    ...rest
  }: Partial<BotRequestRecord> & { fromBotId?: string; from?: string } = {}
): string {
  const record: BotRequestRecord = {
    fromBotId,
    fromBotName: 'Asker',
    toBotId: 'helper',
    toBotName: 'Helper',
    purpose: 'handoff',
    depth: 1,
    askers: [],
    request: null,
    conversation: null,
    ...rest
  }
  const admitted = db.admitBotRequest({
    rootKey: subject,
    fromBotId,
    toBotId: 'helper',
    purpose: 'handoff',
    depth: 1,
    record: JSON.stringify(record),
    message: { from, to, subject, type: 'handoff', runId }
  })
  if (admitted.kind !== 'sent') {
    throw new Error(`not admitted: ${admitted.kind}`)
  }
  return admitted.message.id
}

/** A worker's report to the chat, still in its mailbox. */
const report = (subject: string): string =>
  db.insertMessage({ from: 'term_worker', to: MAILBOX, subject, type: 'worker_done', runId }).id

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

const mail = (id: string, messageIds: string[]): AgentJournalMessageItem => ({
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
      messages: messageIds.map((messageId) => ({ messageId, runId, from: 'asker' }))
    }
  }
})

/** Mail handed to the chat as send `id`; accepted to open turn `turnId` unless left pending. */
function send(id: string, messageIds: string[], turnId: string, accepted = true): void {
  db.markAsReadAndDelivered(messageIds, { kind: 'session', sessionId: 'chat' })
  const body = mail(id, messageIds)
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
  dispatch({ clientMessageId: id, fence: 1, state: 'pending', turnScope: { kind: 'thread' } })
  if (accepted) {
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
      answeredInTurn: { turn: turnOf(turnId), via: 'start' }
    })
  }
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

/** Turn `turnId`, opened by `messageIds`' send, ran to its end. */
function ranTurn(
  turnId: string,
  messageIds: string[],
  outcome: 'success' | 'failure' = 'success'
): void {
  send(`send-${turnId}`, messageIds, turnId)
  turn(turnId, `send-${turnId}`, outcome)
}

/** A card holding `messageId`, reserved for the chat (stamped delivered) and not yet retired. */
function reserveCard(messageId: string, operationId: string) {
  const row = {
    mailbox_handle: MAILBOX,
    message_id: messageId,
    session_id: 'chat',
    operation_id: operationId,
    minted_at_ms: now++
  }
  expect(db.reserveStructuredMailSend(row)).toBe(true)
  return row
}

/** A worker the chat started; it runs until `finish`. */
function startWorker(): string {
  const task = db.createTask({ runId, spec: 'fix' })
  const id = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: {}
  }).dispatch.id
  db.db
    .prepare(
      "UPDATE dispatch_contexts SET creator_orca_session_id = 'chat', status = 'dispatched' WHERE id = ?"
    )
    .run(id)
  return id
}
const finish = (dispatchId: string): void => {
  db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(dispatchId)
}

const TAKEN = { read: true, taker: { kind: 'session', sessionId: 'chat' } } as const

const endedAt = (id: string): string | null | undefined => db.getBotRequestOutcomeEnd(id)?.endedAt

/** H answered in turn A while a worker ran; the worker since finished. */
function answeredWhileWorking(): { h: string; worker: string } {
  const h = request('fix login')
  send('send-turn-a', [h], 'turn-a')
  turn('turn-a', 'send-turn-a', 'running')
  db.recordBotAnswer(h)
  const worker = startWorker()
  turn('turn-a', 'send-turn-a', 'success')
  return { h, worker }
}

it('ends an answered handoff at the clean turn that leaves nothing running, and the first end stands', async () => {
  const { h, worker } = answeredWhileWorking()
  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', SUCCESS)
  expect(endedAt(h)).toBeNull()

  finish(worker)
  // The report turn replies the result again: the outcome stays answered, and its work ended.
  ranTurn('turn-r', [report('done')])
  expect(db.recordBotAnswer(h)).toBeNull()
  await settleBotRequestTurn(runtime(), 'chat', 'turn-r', SUCCESS)
  const first = endedAt(h)
  expect(first).toEqual(expect.any(String))

  ranTurn('turn-s', [report('late')])
  await settleBotRequestTurn(runtime(), 'chat', 'turn-s', SUCCESS)
  expect(endedAt(h)).toBe(first)
})

it('a report turn on an answered handoff ends it without a second reply', async () => {
  const { h, worker } = answeredWhileWorking()
  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', SUCCESS)
  finish(worker)
  ranTurn('turn-r', [report('done')])

  await settleBotRequestTurn(runtime(), 'chat', 'turn-r', SUCCESS)
  expect(db.getBotRequestOutcome(h)).toBe('answered')
  expect(endedAt(h)).toEqual(expect.any(String))
})

it('waits for a finished worker report reserved for the chat, then its own report turn ends it', async () => {
  const h = request('fix login')
  ranTurn('turn-a', [h])
  db.recordBotAnswer(h)
  // The worker finished during turn A; its report's card waits behind the turn, stamped delivered.
  const done = report('done')
  const card = reserveCard(done, 'card-done')
  expect(hasDeliverableFollowUpMail(db, [MAILBOX], [h])).toBe(false)

  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', SUCCESS)
  expect(endedAt(h)).toBeNull()

  // The report turn ends before its own card retires: its own mail never holds it open.
  ranTurn('turn-r', [done])
  await settleBotRequestTurn(runtime(), 'chat', 'turn-r', SUCCESS)
  expect(endedAt(h)).toEqual(expect.any(String))
  expect(db.retireStructuredMailSend(card, TAKEN)).toBe(true)
})

it('ends it once the report card retired, and never while an unrelated card waits for the chat', async () => {
  const h = request('fix login')
  ranTurn('turn-a', [h])
  db.recordBotAnswer(h)
  const done = report('done')
  const card = reserveCard(done, 'card-done')
  expect(db.retireStructuredMailSend(card, TAKEN)).toBe(true)
  const other = reserveCard(report('other'), 'card-other')

  ranTurn('turn-r', [done])
  await settleBotRequestTurn(runtime(), 'chat', 'turn-r', SUCCESS)
  expect(endedAt(h)).toBeNull()

  expect(db.retireStructuredMailSend(other, TAKEN)).toBe(true)
  ranTurn('turn-s', [other.message_id])
  await settleBotRequestTurn(runtime(), 'chat', 'turn-s', SUCCESS)
  expect(endedAt(h)).toEqual(expect.any(String))
})

it('a batched card of two worker reports is the turn own mail, but a third reserved card holds it', async () => {
  const h = request('fix login')
  ranTurn('turn-a', [h])
  db.recordBotAnswer(h)
  const [one, two] = [report('one'), report('two')]
  const batch = [reserveCard(one, 'card-batch'), reserveCard(two, 'card-batch')]
  const third = reserveCard(report('three'), 'card-third')

  ranTurn('turn-r', [one, two])
  await settleBotRequestTurn(runtime(), 'chat', 'turn-r', SUCCESS)
  expect(endedAt(h)).toBeNull()

  for (const card of [...batch, third]) {
    expect(db.retireStructuredMailSend(card, TAKEN)).toBe(true)
  }
  ranTurn('turn-s', [third.message_id])
  await settleBotRequestTurn(runtime(), 'chat', 'turn-s', SUCCESS)
  expect(endedAt(h)).toEqual(expect.any(String))
})

it.each([
  ['its own turn reads as running again', () => turn('turn-a', 'send-turn-a', 'running')],
  ['a newer turn runs', () => turn('turn-b', 'send-turn-a', 'running')],
  ['a newer turn already ended', () => ranTurn('turn-b', [report('later')])],
  ['a send waits to be handed to the agent', () => send('send-p', [report('p')], 'turn-p', false)]
])('defers the end while %s', async (_case, after) => {
  const h = request('fix login')
  ranTurn('turn-a', [h])
  db.recordBotAnswer(h)
  after()

  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', SUCCESS)
  expect(endedAt(h)).toBeNull()
})

it('defers when a newer turn starts and ends inside the attribution read, then that turn ends it', async () => {
  const h = request('fix login')
  ranTurn('turn-a', [h])
  db.recordBotAnswer(h)
  duringAttribution = () => ranTurn('turn-b', [report('later')])

  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', SUCCESS)
  expect(endedAt(h)).toBeNull()
  await settleBotRequestTurn(runtime(), 'chat', 'turn-b', SUCCESS)
  expect(endedAt(h)).toEqual(expect.any(String))
})

it('reads the newest turn by the id a completion names', async () => {
  ranTurn('turn-a', [request('fix login')])
  expect(readJournalSqlInput(scope(), { kind: 'newest-turn' })).toMatchObject({
    turn: { turnId: 'turn-a', state: 'completed' }
  })
})

it('a queued report beside a third bot request holds the end, and the unanswered path is unchanged', async () => {
  const h = request('fix login')
  ranTurn('turn-a', [h])
  db.recordBotAnswer(h)
  report('done')
  const third = request('another job')
  // The existing unanswered rule yields to a queued request; the end waits on any mail.
  expect(hasDeliverableFollowUpMail(db, [MAILBOX], [h])).toBe(false)

  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', SUCCESS)
  expect(endedAt(h)).toBeNull()
  expect(db.getBotRequestOutcome(third)).toBeNull()
})

it('a linked child request still open holds the end', async () => {
  const h = request('fix login')
  ranTurn('turn-a', [h])
  db.recordBotAnswer(h)
  vi.spyOn(db, 'hasOpenChildBotRequest').mockReturnValue(true)

  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', SUCCESS)
  expect(endedAt(h)).toBeNull()
})

it.each([
  ['cancelled', { outcome: 'cancellation' }],
  ['superseded', { outcome: 'superseded' }],
  ['with no verdict', undefined],
  ['waiting on its person', { outcome: 'success', awaitingUser: true }]
] as const)('a turn %s never ends the handoff', async (_case, ended) => {
  const h = request('fix login')
  ranTurn('turn-a', [h])
  db.recordBotAnswer(h)

  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', ended)
  expect(endedAt(h)).toBeNull()
})

it('a failed or usage-limited turn never ends the handoff', async () => {
  const h = request('fix login')
  ranTurn('turn-a', [h])
  db.recordBotAnswer(h)

  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', { outcome: 'failure' })
  await settleBotRequestFailure(runtime(), {
    sessionId: 'chat',
    agent: 'codex',
    kind: 'turn',
    id: agentJournalItemKey(turnOf('turn-a')),
    outcome: 'failure',
    read: async () => null
  })
  expect(endedAt(h)).toBeNull()
  // Only an answered or posted handoff is ever ended.
  const unanswered = request('never answered')
  db.recordBotRequestOutcome(unanswered, 'unanswered')
  db.recordBotHandoffEnded(unanswered)
  expect(endedAt(unanswered)).toBeNull()
})

it('a handoff already ended costs two key reads and nothing else', async () => {
  const h = request('fix login')
  ranTurn('turn-a', [h])
  db.recordBotAnswer(h)
  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', SUCCESS)
  const first = endedAt(h)
  expect(first).toEqual(expect.any(String))

  input.mockClear()
  const prepare = vi.spyOn(db.db, 'prepare')
  const child = vi.spyOn(db, 'hasOpenChildBotRequest')
  ranTurn('turn-r', [report('late')])
  await settleBotRequestTurn(runtime(), 'chat', 'turn-r', SUCCESS)
  expect(endedAt(h)).toBe(first)
  expect(input).not.toHaveBeenCalled()
  // The chat's active-work check never runs.
  expect(prepare.mock.calls.filter(([sql]) => String(sql).includes('dispatch_contexts'))).toEqual(
    []
  )
  expect(child).not.toHaveBeenCalled()
})

it("finds the chat's reserved cards through its session index", () => {
  const plan = db.db
    .prepare('EXPLAIN QUERY PLAN SELECT message_id FROM structured_mail_sends WHERE session_id = ?')
    .all('chat')
    .map((row) => String(row.detail))
  expect(plan).toEqual([
    'SEARCH structured_mail_sends USING INDEX idx_structured_mail_sends_session (session_id=?)'
  ])
})

// A Home Chat read a handoff and was then replaced. The new Home (its turns read from the journal
// above) hears of it only from the handover notice, so its turns on that notice settle the handoff.
const OLD_HOME = testOrcaSessionId('00000000-0000-4000-8000-0000000001d0')
const NEW_HOME = testOrcaSessionId('00000000-0000-4000-8000-00000000e3e0')
const THIRD_HOME = testOrcaSessionId('00000000-0000-4000-8000-00000000d3e0')

function readInOldHome(record?: Parameters<typeof request>[2]): string {
  const id = request('fix login', `orca_session_id:${OLD_HOME}`, record)
  db.markAsReadAndDelivered([id], { kind: 'session', sessionId: OLD_HOME })
  return id
}

/** The new Home's handover notice. */
async function replaceHome(from = OLD_HOME, to = NEW_HOME): Promise<string> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handover reads only the bot's id.
  await handOverReplacedBotChatRuns(runtime(), { id: 'helper' } as never, from, to)
  const mail = db.getAllMessagesForHandle(`orca_session_id:${to}`)
  return mail.find((message) => !message.read)!.id
}

const askerTold = () => db.getAllMessagesForHandle(`run:${runId}`).map(({ body }) => body)

it("a new Home's turn on its handover notice ends the handoff the old one had read", async () => {
  const handoff = readInOldHome()
  ranTurn('turn-a', [await replaceHome()])

  await settleBotRequestTurn(runtime(), NEW_HOME, 'turn-a', SUCCESS)
  expect(db.getBotRequestOutcome(handoff)).toBe('unanswered')
  expect(askerTold()).toEqual([])
})

it("a new Home's failed turn on its handover notice tells the handoff's sender why", async () => {
  const handoff = readInOldHome()
  ranTurn('turn-a', [await replaceHome()], 'failure')

  await settleBotRequestFailure(runtime(), {
    sessionId: NEW_HOME,
    agent: 'codex',
    kind: 'turn',
    id: agentJournalItemKey(turnOf('turn-a')),
    outcome: 'failure',
    read: async () => null
  })
  expect(db.getBotRequestOutcome(handoff)).toBe('unanswered')
  expect(askerTold()).toEqual([expect.stringContaining('It ended without answering')])
})

it('a worker the old Home started holds its handoffs open until the new Home hears its report', async () => {
  const [open, answered] = [readInOldHome(), readInOldHome()]
  const run = db.createRun({
    objective: 'fix login',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: OLD_HOME
  })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: OLD_HOME },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: db.createTask({ runId: run.id, spec: 'fix login' }).id,
    startOptions: {}
  })
  ranTurn('turn-a', [await replaceHome()])
  db.recordBotAnswer(answered)
  await settleBotRequestTurn(runtime(), NEW_HOME, 'turn-a', SUCCESS)
  expect(db.getBotRequestOutcome(open)).toBeNull()
  expect(endedAt(answered)).toBeNull()

  finish(dispatch.id)
  ranTurn('turn-r', [report('done')])
  await settleBotRequestTurn(runtime(), NEW_HOME, 'turn-r', SUCCESS)
  expect(db.getBotRequestOutcome(open)).toBe('unanswered')
  expect(endedAt(answered)).toEqual(expect.any(String))
})

const STRANGER = {
  kind: 'person',
  source: 'slack',
  userId: 'U_STRANGER',
  workspaceId: null,
  role: null
} as const

/** Whom the new Home's newest turn acts for. */
async function newHomeTurn() {
  db.recordBotConversationActsFor(NEW_HOME, { actsFor: [{ kind: 'owner' }] })
  const { turn } = await readBotTurn(runtime(), db, NEW_HOME)
  return turn
}

it("a turn on the handover notice acts for the listed requests' askers, never the owner alone", async () => {
  const handoff = readInOldHome({ askers: [STRANGER] })
  const unreadable = readInOldHome()
  db.db.prepare("UPDATE bot_requests SET record = '{' WHERE message_id = ?").run(unreadable)
  ranTurn('turn-a', [await replaceHome()])

  const acting = {
    askers: [{ kind: 'owner' }, STRANGER, { kind: 'unknown' }],
    requestIds: [handoff, unreadable]
  }
  const turn = await newHomeTurn()
  expect(turn).toMatchObject(acting)
  expect(turnActsForOwner(turn)).toBe(false)

  // Replaced again while that turn runs: the requests move on, whom the turn acts for doesn't.
  await replaceHome(NEW_HOME, THIRD_HOME)
  expect(await newHomeTurn()).toMatchObject(acting)
  await settleBotRequestTurn(runtime(), NEW_HOME, 'turn-a', SUCCESS)
  expect(db.getBotRequestOutcome(handoff)).toBeNull()
})

it('a carried handoff the new Home passes to another bot stays open while that bot works', async () => {
  const handoff = readInOldHome()
  ranTurn('turn-a', [await replaceHome()])
  const link = answersRequest(db, { turn: await newHomeTurn() })
  expect(link).toEqual({ answersRequest: handoff })
  request('fix login further', 'orca_session_id:third-bot', {
    from: `orca_session_id:${NEW_HOME}`,
    fromBotId: 'helper',
    ...link
  })
  await settleBotRequestTurn(runtime(), NEW_HOME, 'turn-a', SUCCESS)
  expect(db.getBotRequestOutcome(handoff)).toBeNull()
})
