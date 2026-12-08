// Real-journal tests for start-failure pending notices and handoff turn-end settlement across
// self-chat forwards (`bot-request-outcome.ts`). Uses only invented ids and names.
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
import { journalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-status-inputs'
import { agentSessionFailureWords } from '../../shared/agent-session/failures/agent-session-failure-words'
import type { ResolveDispatchInput } from '../native-chat/agent-session-journal/journal-store-contracts'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { recordBotRequestForwards } from '../runtime/orchestration/db/bot-requests/bot-request-forwards'
import {
  settleBotRequestFailure,
  settleBotRequestTurn
} from '../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
import { codexTurnLifecycleIdentity } from '../codex/structured/journal/codex-structured-journal-translation-turns'
import { codexProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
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
const HOME_SESSION = testOrcaSessionId('00000000-0000-4000-8000-00000000c4a7')
const TURN_A = codexTurnLifecycleIdentity('chat', 'turn-a')
const TURN_B = codexTurnLifecycleIdentity('chat', 'turn-b')

let directory = ''
let journalDb: Database
let db: OrchestrationDb
let runId = ''
let now = 1_800_000_000_000
let ordinal = 0

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-bot-forward-settlement-'))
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settlement reads only these runtime members on this path.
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
  dispatch({ clientMessageId: id, fence: 1, state: 'pending', turnScope: { kind: 'thread' } })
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

function turn(turnId: string, clientMessageId: string): void {
  transaction(() =>
    applyJournalDomainItem(
      journalDb,
      target,
      {
        kind: 'item',
        identity: codexTurnLifecycleIdentity('chat', turnId),
        body: {
          kind: 'turn',
          turnId,
          state: 'completed',
          outcome: 'success',
          userItemId: agentJournalSubmissionKey(clientMessageId)
        },
        options: { turnScope: { kind: 'thread' }, fence: 1 }
      },
      now++
    )
  )
}

function refuseStart(clientMessageId: string, messageId: string): void {
  const body = mail(clientMessageId, messageId)
  db.reserveStructuredMailSend({
    mailbox_handle: 'orca_session_id:chat',
    message_id: messageId,
    session_id: 'chat',
    operation_id: clientMessageId,
    minted_at_ms: now
  })
  transaction(() =>
    applyJournalDomainSubmission(
      journalDb,
      directory,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId,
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
  transaction(() =>
    applyJournalDomainDispatch(
      journalDb,
      target,
      {
        kind: 'dispatch',
        input: {
          clientMessageId,
          fence: 1,
          state: 'rejected',
          ...agentSessionFailureWords({ kind: 'hostStopped' }, { surface: 'rejection' })
        }
      },
      now++
    )
  )
}

it('follows self-chat forwards for start-failure pending notices and handoff settlement', async () => {
  const admitOriginal = (subject: string, purpose: 'question' | 'handoff', fromWorker = false) => {
    const admitted = db.admitBotRequest({
      rootKey: subject,
      fromBotId: 'asker',
      toBotId: 'helper',
      purpose,
      depth: 1,
      record: JSON.stringify({
        fromBotId: 'asker',
        fromBotName: 'Asker',
        ...(fromWorker ? { fromWorker: true } : {}),
        toBotId: 'helper',
        toBotName: 'Helper',
        purpose,
        depth: 1,
        askers: [],
        request: null,
        conversation: null
      } satisfies BotRequestRecord),
      message: {
        from: `run:${runId}`,
        to: 'orca_session_id:chat',
        subject,
        type: purpose,
        runId
      }
    })
    if (admitted.kind !== 'sent') {
      throw new Error(`not admitted: ${admitted.kind}`)
    }
    return admitted.message.id
  }

  const admitForward = (id: string, originalId: string) => {
    db.admitBotRequest({
      rootKey: `fwd-${id}`,
      fromBotId: 'helper',
      toBotId: 'helper',
      purpose: 'handoff',
      depth: 2,
      record: JSON.stringify({
        fromBotId: 'helper',
        fromBotName: 'Helper',
        toBotId: 'helper',
        toBotName: 'Helper',
        purpose: 'handoff',
        depth: 2,
        askers: [],
        request: null,
        conversation: null
      } satisfies BotRequestRecord),
      message: {
        id,
        from: `orca_session_id:${HOME_SESSION}`,
        to: 'orca_session_id:chat',
        subject: 'Forwarded work',
        type: 'handoff',
        runId
      },
      onAdmitted: () => recordBotRequestForwards(db, id, [originalId])
    })
  }

  const askerMail = () =>
    db
      .getAllMessagesForHandle(`run:${runId}`, 20)
      .toReversed()
      .map(({ body, thread_id }) => ({ body, thread: thread_id }))

  // 1. Start failure before handover on a forward notifies original asker, not main chat.
  const q1 = admitOriginal('review release notes', 'question')
  const f1 = 'msg_fwd_pending_1'
  admitForward(f1, q1)
  refuseStart('m1', f1)
  await settleBotRequestFailure(runtime(), {
    kind: 'refused-send',
    sessionId: 'chat',
    agent: 'codex',
    id: agentJournalSubmissionKey('m1'),
    outcome: 'failure',
    read: async (): Promise<AgentJournalSnapshot> => {
      const submission = journalDomainSubmission(
        new JournalSqlScope(journalDb, 'chat', 'epoch'),
        'm1'
      )
      return {
        sessionId: 'chat',
        cursor: { epoch: 'epoch', sequence: 1 },
        items: [],
        submissions: submission ? [submission] : []
      }
    }
  })
  expect(askerMail()).toEqual([{ body: expect.stringContaining(q1), thread: null }])
  expect(db.getAllMessagesForHandle(`orca_session_id:${HOME_SESSION}`, 10)).toEqual([])

  // 2. Forwarded handoff: original handoff stays open while forward is open, and settles back
  // to the original asker when the forward's chat ends without answering (main chat never woken).
  const h1 = admitOriginal('ship the docs', 'handoff', true)
  const f2 = 'msg_fwd_handoff_1'
  admitForward(f2, h1)

  send('m2', h1, { turn: TURN_A, via: 'start' })
  turn('turn-a', 'm2')
  await settleBotRequestTurn(runtime(), 'chat', 'turn-a', { outcome: 'success' })
  expect(db.getBotRequestOutcome(h1)).toBeNull()

  send('m3', f2, { turn: TURN_B, via: 'start' })
  turn('turn-b', 'm3')
  await settleBotRequestTurn(runtime(), 'chat', 'turn-b', { outcome: 'success' })
  expect(db.getBotRequestOutcome(h1)).toBe('unanswered')
  expect(db.getBotRequestOutcome(f2)).toBe('unanswered')
  expect(askerMail().at(-1)?.body).toContain("couldn't take it")
  expect(db.getAllMessagesForHandle(`orca_session_id:${HOME_SESSION}`, 10)).toEqual([])
})
