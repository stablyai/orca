import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import {
  agentSessionFailureWords,
  type AgentJournalDispatchRejection
} from '../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type {
  AgentJournalTurnLifecycle,
  AgentJournalTurnLifecycleState
} from '../../shared/agent-session/journal/agent-journal-turn-lifecycle'
import { checkDispatchAuthority } from '../codex/structured/turns/codex-structured-dispatch-authority'
import { StructuredAgentSessionInputNotAdmitted } from '../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import {
  cutJournalConnectorReplies,
  fillJournalConnectorReplies,
  holdJournalConnectorRepliesForRetry,
  recutJournalConnectorReplies,
  releaseJournalConnectorClaim,
  sentJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import {
  readJournalConnectorReplies,
  readOwedJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { applyJournalDomainControlCommand } from '../native-chat/agent-session-journal/writing/journal-domain-control-command'
import { applyJournalDomainDispatch } from '../native-chat/agent-session-journal/dispatch/journal-domain-dispatch'
import { applyJournalDomainItem } from '../native-chat/agent-session-journal/items/journal-domain-item'
import { readJournalDomainOperationWindow } from '../native-chat/agent-session-journal/operation-window/journal-domain-operation-window'
import { applyJournalDomainQueueCommand } from '../native-chat/agent-session-journal/queued-messages/journal-domain-queue-command'
import { journalDomainQueueRow } from '../native-chat/agent-session-journal/journal-domain-queue-rows'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/database/journal-domain-schema'
import { nextJournalDomainQueueCard } from '../native-chat/agent-session-journal/submissions/journal-domain-submission-consume'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { JournalSqlScope } from '../native-chat/agent-session-journal/chat-reads/journal-sql-scope'
import Database from '../sqlite/sync-database'
import {
  replyEventsOf,
  type ConnectorReplyCutJournal
} from '../connector-cloud/connector-reply-outbox'
import type { ConnectorReplyBody } from '../connector-cloud/connector-replies'
import { ConnectorTurnEvents } from '../connector-cloud/connector-turn-events'
import { CONNECTOR_REPLIES_OUTBOX_FEATURE } from '../../shared/connectors/connector-cloud-contract'
import { CONNECTOR_REPLIES_STOP_COVERED_FEATURE } from '../../shared/connector-cloud-features'
import { conversationReplyFill } from './external-conversation-reply-fill'
import { ConnectorReplyRecovery } from './external-conversation-reply-recovery'

// A person's Stop while a message from a connected thread waits behind the running turn: the real
// journal writer, reply recovery over the real journal, and the events the outbox would send.
const NOW = 1_800_000_000_000
const target = { sessionId: 'chat-1', epoch: 'e' }
const SLACK = { source: 'slack', externalId: 'slack:T1:C1:1.2' }
let dir = ''
let db: Database
let now = NOW
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-stop-followup-'))
  db = new Database(join(dir, 'journal.db'))
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
     VALUES('workspace','chat-1','e',10,1)`
  ).run()
  now = NOW
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const inWriter = (write: () => unknown) => {
  db.exec('BEGIN IMMEDIATE')
  write()
  db.exec('COMMIT')
}

const fromSlack = (deliveryId: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: deliveryId }],
  connectorDelivery: { account: 'account-a', conversation: SLACK, deliveryId }
})
const typed: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'typed in Orca' }]
}

function admit(messageId: string, body: AgentJournalMessageItem, card?: string): void {
  inWriter(() =>
    applyJournalDomainSubmission(
      db,
      dir,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId: messageId,
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint('chat-1', body),
          fence: 1,
          handoverRecorded: true,
          origin: 'client',
          source: { kind: 'user' }
        },
        ...(card ? { consume: { messageId: card, expect: 'waiting' as const } } : {})
      },
      {
        identity: {
          ...target,
          workspaceId: 'workspace',
          hostId: 'host',
          agent: 'claude',
          providerHandle: null
        }
      },
      now++
    )
  )
}

type TurnEnd = Partial<Pick<AgentJournalTurnLifecycle, 'outcome' | 'steered'>> & {
  state: AgentJournalTurnLifecycleState
}

/** A provider turn the message opened, as its agent reports it. */
const turn = (id: string, opener: string, end: TurnEnd = { state: 'running' }) =>
  inWriter(() =>
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity: { provider: 'claude', sessionId: 'chat-1', uuid: id },
        body: {
          kind: 'turn',
          turnId: id,
          startedAt: NOW,
          userItemId: agentJournalSubmissionKey(opener),
          ...end
        },
        options: { turnScope: { kind: 'thread' }, fence: 1 }
      },
      now++
    )
  )
const STOPPED: TurnEnd = { state: 'interrupted', outcome: 'cancellation' }

function runs(messageId: string, opener: string | AgentJournalMessageItem, turnId: string): void {
  admit(messageId, typeof opener === 'string' ? fromSlack(opener) : opener)
  inWriter(() =>
    applyJournalDomainDispatch(
      db,
      target,
      {
        kind: 'dispatch',
        input: { clientMessageId: messageId, fence: 1, state: 'accepted', providerIdentity: null }
      },
      now++
    )
  )
  turn(turnId, messageId)
}

const handOver = (messageId: string) =>
  inWriter(() =>
    applyJournalDomainDispatch(
      db,
      target,
      {
        kind: 'dispatch',
        input: {
          clientMessageId: messageId,
          fence: 1,
          state: 'pending',
          turnScope: { kind: 'thread' }
        }
      },
      now++
    )
  )

/** msg1 runs turn-1; msg2 arrives from the same thread as a steer card the delivery loop takes. */
function followUpWaits(
  body: AgentJournalMessageItem,
  handedOver: boolean,
  opener: string | AgentJournalMessageItem = 'msg1'
): void {
  runs('m1', opener, 'turn-1')
  inWriter(() =>
    applyJournalDomainQueueCommand(
      db,
      dir,
      target,
      { kind: 'queue-insert', input: { messageId: 'card-2', body, deliveryMode: 'steer' } },
      now++
    )
  )
  admit('m2', body, 'card-2')
  if (handedOver) {
    handOver('m2')
  }
}

/** A person's Stop of the running turn (null: none was running), as the host accepts it; `cloud`:
 *  whether the connector's cloud lists replies.stopCovered. */
function stop(
  liveTurnId: string | null = 'turn-1',
  cloud: 'takes stop_covered' | 'older' = 'takes stop_covered'
) {
  db.exec('BEGIN IMMEDIATE')
  const accepted = applyJournalDomainControlCommand(
    db,
    target,
    {
      kind: 'stop-accept',
      event: { reason: 'user-stop' },
      fence: 1,
      liveTurnId,
      ...(cloud === 'takes stop_covered' ? { coversConnectorFollowUps: true as const } : {})
    },
    {},
    now++
  )
  db.exec('COMMIT')
  return accepted
}

const reject = (messageId: string, rejection: AgentJournalDispatchRejection) =>
  inWriter(() =>
    applyJournalDomainDispatch(
      db,
      target,
      {
        kind: 'dispatch',
        input: { clientMessageId: messageId, fence: 1, state: 'rejected', ...rejection }
      },
      now++
    )
  )
const neverSent = agentSessionFailureWords(
  agentSessionFailureFact('cancelled', { neverReachedAgent: true }),
  { surface: 'rejection' }
)
// Codex's own pre-send check, aborted by the Stop while the follow-up was being handed over.
function codexRefusal() {
  const host = { dispatchEchoes: { disarm: () => {} } }
  const controller = new AbortController()
  controller.abort()
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only dispatchEchoes.
    checkDispatchAuthority(host as never, 'm2', controller.signal)
  } catch (error) {
    if (error instanceof StructuredAgentSessionInputNotAdmitted && error.outcome) {
      return error.outcome
    }
  }
  throw new Error('Codex admitted an aborted send')
}
// How each agent drops the follow-up it held when the Stop lands; null: the Stop withdrew it
// before handover.
const PROVIDERS = {
  // ACP without steering holds it in memory and rejects it as never sent.
  acp: () => reject('m2', neverSent),
  // Claude settles the queued input its interrupt cancelled as unrun.
  claude: () =>
    inWriter(() =>
      applyJournalDomainDispatch(
        db,
        target,
        {
          kind: 'late-dispatch',
          input: {
            clientMessageId: 'm2',
            fence: 1,
            state: 'rejected',
            unrun: true,
            ...agentSessionFailureWords(agentSessionFailureFact('cancelled'), {
              surface: 'rejection'
            })
          }
        },
        now++
      )
    ),
  'codex during handover': () => reject('m2', codexRefusal()),
  'codex before handover': null
} as const

const journal: ConnectorReplyCutJournal = {
  read: async (sessionId) =>
    readJournalConnectorReplies(db).filter(
      (row) => sessionId === undefined || row.sessionId === sessionId
    ),
  readOwed: async (account, after, limit) =>
    readOwedJournalConnectorReplies(db, account, after, limit),
  fillOutcomes: async (fills) => fillJournalConnectorReplies(db, fills, now++) > 0,
  sent: async (keys) => sentJournalConnectorReplies(db, keys, now++),
  cut: async (rows) => cutJournalConnectorReplies(db, rows) > 0,
  recut: async (claim, cut, failure) => recutJournalConnectorReplies(db, claim, cut, failure) > 0,
  releaseClaim: async (claim) => releaseJournalConnectorClaim(db, claim) > 0,
  holdForRetry: async (rows) => holdJournalConnectorRepliesForRetry(db, rows) > 0
}

/** Reply recovery settles the chat over its real journal, as it does 2 s after each change. */
async function recoverySettles(): Promise<void> {
  const recovery = new ConnectorReplyRecovery({
    journal: () => journal,
    chat: () => ({
      conversation: async () => ({}),
      journalReads: async () => ({
        canonicalItemIds: async (ids: readonly string[]) =>
          ids.map((itemId) => ({ itemId, canonicalItemId: itemId })),
        operationWindow: async (query) =>
          readJournalDomainOperationWindow(new JournalSqlScope(db, 'chat-1', 'e'), query)
      }),
      observeJournalPublications: () => () => {}
    }),
    hasSession: () => true,
    isBot: () => true,
    agentOf: () => 'claude',
    fillTurn: conversationReplyFill(
      () => journal,
      () => {}
    ),
    filled: () => {}
  })
  await recovery.boot()
}

/** The reply events the outbox sends next, and the cloud's accepting them. */
function told() {
  const rows = readOwedJournalConnectorReplies(db, 'account-a', null, 50)
  sentJournalConnectorReplies(db, rows, now++)
  return replyEventsOf(rows.flatMap((row) => (row.fill ? [{ ...row, fill: row.fill }] : []))).map(
    ({ outcome, answerDeliveryId, deliveryIds, failure }) => ({
      outcome,
      answerDeliveryId,
      deliveryIds,
      ...(failure ? { failure: failure.category } : {})
    })
  )
}
const cardState = () => journalDomainQueueRow(db, target, 'card-2')?.card.state
const COVERED = { outcome: 'stop_covered', answerDeliveryId: 'msg2', deliveryIds: ['msg2'] }
const STOPPED_TURN = { outcome: 'cancelled', answerDeliveryId: 'msg1', deliveryIds: ['msg1'] }

it.each(Object.entries(PROVIDERS))(
  '%s: a Stop takes the waiting thread follow-up out of the queue, told by itself as covered',
  async (_provider, rejected) => {
    followUpWaits(fromSlack('msg2'), rejected !== null)
    const accepted = stop()
    rejected?.()
    expect(cardState()).toBe('withdrawn')
    const published = accepted.cards.map((card) => card.messageId)
    expect(new Set(published).size).toBe(published.length)
    // Told at once and alone, never naming msg1; recovery never fills it again.
    await recoverySettles()
    expect(told()).toEqual([COVERED])
    turn('turn-1', 'm1', STOPPED)
    await recoverySettles()
    expect(told()).toEqual([STOPPED_TURN])
  }
)

it.each([
  ['ACP', () => reject('m2', neverSent)],
  ['Codex', () => reject('m2', codexRefusal())]
])(
  'with an older cloud a Stop keeps the follow-up paused and owed, never failed (%s)',
  async (_agent, rejected) => {
    followUpWaits(fromSlack('msg2'), true)
    stop('turn-1', 'older')
    rejected()
    expect(cardState()).toBe('waiting')
    turn('turn-1', 'm1', STOPPED)
    await recoverySettles()
    expect(told()).toEqual([STOPPED_TURN])
    expect(readJournalConnectorReplies(db).map((row) => [row.deliveryId, row.fill])).toEqual([
      ['msg2', undefined]
    ])
  }
)

it('a Stop with nothing waiting tells only the stopped turn', async () => {
  runs('m1', 'msg1', 'turn-1')
  stop()
  turn('turn-1', 'm1', STOPPED)
  await recoverySettles()
  expect(told()).toEqual([STOPPED_TURN])
})

it.each(Object.entries(PROVIDERS).filter(([, rejected]) => rejected !== null))(
  '%s: a steer typed in Orca that a Stop sends back waits as an ordinary card',
  (_provider, rejected) => {
    followUpWaits(typed, true)
    stop()
    rejected?.()
    expect(journalDomainQueueRow(db, target, 'card-2')?.card).toMatchObject({
      state: 'waiting',
      deliveryMode: 'queue'
    })
    turn('turn-1', 'm1', STOPPED)
    runs('m3', typed, 'turn-2')
    const steer = nextJournalDomainQueueCard(db, target, {
      reopenFloor: null,
      now,
      steer: true,
      automatic: true
    })
    expect(steer).toEqual({ kind: 'selected', card: null })
  }
)

it('a turn that ends on its own while the Stop lands keeps its failure', async () => {
  followUpWaits(fromSlack('msg2'), true)
  stop()
  PROVIDERS.acp()
  turn('turn-1', 'm1', { state: 'completed', outcome: 'failure' })
  await recoverySettles()
  expect(told()).toEqual([
    { outcome: 'failed', answerDeliveryId: 'msg1', deliveryIds: ['msg1'], failure: 'agent_error' },
    COVERED
  ])
})

/** The real events transport over the journal: the outbox route of a cloud that takes stop_covered
 *  (or one rolled back past it), or the /replies kill switch. */
function transport(
  route: 'outbox' | 'rolled-back outbox' | 'replies',
  posts: ConnectorReplyBody[] = []
) {
  const events = new ConnectorTurnEvents(dir, 'account-a', undefined, {
    journal: () => journal,
    onOwed: () => {},
    post: async (body) => {
      posts.push(body)
      return { ok: true, value: {} }
    },
    hostName: () => 'laptop'
  })
  events.useCloudFeatures(
    new Set(
      route === 'replies'
        ? []
        : [
            CONNECTOR_REPLIES_OUTBOX_FEATURE,
            ...(route === 'outbox' ? [CONNECTOR_REPLIES_STOP_COVERED_FEATURE] : [])
          ]
    )
  )
  events.useReplyFlush(() => {})
  return events
}

it('the outbox sends the covered follow-up alone, and /replies posts nothing for it', async () => {
  followUpWaits(fromSlack('msg2'), true)
  stop()
  PROVIDERS.acp()
  const outbox = transport('outbox')
  await outbox.drainReplies()
  const head = outbox.next(1)
  expect(head?.batch).toEqual([expect.objectContaining(COVERED)])
  outbox.clear()
  const posts: ConnectorReplyBody[] = []
  const replies = transport('replies', posts)
  turn('turn-1', 'm1', STOPPED)
  await recoverySettles()
  await replies.drainReplies()
  expect(posts.map((post) => [post.answerDeliveryId, post.text])).toEqual([
    ['msg1', 'Stopped on laptop.']
  ])
  expect(readJournalConnectorReplies(db)).toEqual([])
  replies.clear()
})

it('a cloud rolled back past stop_covered is told the covered follow-up as withdrawn', async () => {
  followUpWaits(fromSlack('msg2'), true)
  stop()
  PROVIDERS.acp()
  const outbox = transport('rolled-back outbox')
  await outbox.drainReplies()
  expect(outbox.next(1)?.batch).toEqual([
    expect.objectContaining({ ...COVERED, outcome: 'withdrawn' })
  ])
  outbox.clear()
})

it('a Stop of a turn typed in Orca tells the waiting thread follow-up its own Stopped', async () => {
  followUpWaits(fromSlack('msg2'), true, typed)
  stop()
  PROVIDERS.acp()
  expect(cardState()).toBe('withdrawn')
  turn('turn-1', 'm1', STOPPED)
  await recoverySettles()
  expect(told()).toEqual([{ ...COVERED, outcome: 'withdrawn' }])
})

it('a message a Stop takes back before any turn is told under its own key', async () => {
  runs('m0', 'msg0', 'turn-0')
  stop('turn-0')
  turn('turn-0', 'm0', STOPPED)
  await recoverySettles()
  told()
  admit('m1', fromSlack('msg1'))
  handOver('m1')
  stop(null)
  reject('m1', neverSent)
  expect(told()).toEqual([
    { outcome: 'withdrawn', answerDeliveryId: 'msg1', deliveryIds: ['msg1'] }
  ])
})

it('a send cancelled without a person’s Stop keeps its failure', async () => {
  admit('m1', fromSlack('msg1'))
  handOver('m1')
  reject('m1', neverSent)
  await recoverySettles()
  expect(told()).toEqual([
    { outcome: 'failed', answerDeliveryId: 'msg1', deliveryIds: ['msg1'], failure: 'agent_error' }
  ])
})
