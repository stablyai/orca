import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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
import { applyJournalDomainControlCommand } from '../native-chat/agent-session-journal/journal-domain-control-command'
import { applyJournalDomainDispatch } from '../native-chat/agent-session-journal/journal-domain-dispatch'
import { applyJournalDomainItem } from '../native-chat/agent-session-journal/journal-domain-item'
import { readJournalDomainOperationWindow } from '../native-chat/agent-session-journal/journal-domain-operation-window'
import { applyJournalDomainQueueCommand } from '../native-chat/agent-session-journal/journal-domain-queue-command'
import { journalDomainQueueRow } from '../native-chat/agent-session-journal/journal-domain-queue-rows'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/journal-domain-schema'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { JournalSqlScope } from '../native-chat/agent-session-journal/journal-sql-scope'
import Database from '../sqlite/sync-database'
import {
  drainReplyId,
  replyEventsOf,
  type ConnectorReplyCutJournal
} from '../connector-cloud/connector-reply-outbox'
import type { ConnectorReplyBody } from '../connector-cloud/connector-replies'
import { ConnectorTurnEvents } from '../connector-cloud/connector-turn-events'
import { CONNECTOR_REPLIES_OUTBOX_FEATURE } from '../../shared/connectors/connector-cloud-contract'
import { CONNECTOR_LIMITS } from '../../../cloud/packages/connector-contract/src/connector-limits'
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

function runs(messageId: string, deliveryId: string, turnId: string): void {
  admit(messageId, fromSlack(deliveryId))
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
function followUpWaits(body: AgentJournalMessageItem, handedOver: boolean): void {
  runs('m1', 'msg1', 'turn-1')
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

/** A person's Stop of the running turn (null: none was running), as the host accepts it. */
function stop(liveTurnId: string | null = 'turn-1') {
  db.exec('BEGIN IMMEDIATE')
  const accepted = applyJournalDomainControlCommand(
    db,
    target,
    { kind: 'stop-accept', event: { reason: 'user-stop' }, fence: 1, liveTurnId },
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

/** The reply events the outbox sends next (held rows stay), and the cloud's accepting them. */
function told() {
  const rows = readOwedJournalConnectorReplies(db, 'account-a', null, 50).filter(
    (row) => !row.heldForAnswer
  )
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

it.each(Object.entries(PROVIDERS))(
  '%s: a Stop takes the waiting thread follow-up out of the queue under the one stopped notice',
  async (_provider, rejected) => {
    followUpWaits(fromSlack('msg2'), rejected !== null)
    const accepted = stop()
    rejected?.()
    expect(cardState()).toBe('withdrawn')
    const published = accepted.cards.map((card) => card.messageId)
    expect(new Set(published).size).toBe(published.length)
    // Settled at once, but told only after the stopped turn's own end, which recovery never
    // refills while that turn still runs.
    await recoverySettles()
    expect(told()).toEqual([])
    turn('turn-1', 'm1', STOPPED)
    await recoverySettles()
    expect(told()).toEqual([
      { outcome: 'cancelled', answerDeliveryId: 'msg1', deliveryIds: ['msg1'] }
    ])
    expect(told()).toEqual([
      { outcome: 'withdrawn', answerDeliveryId: 'msg1', deliveryIds: ['msg1', 'msg2'] }
    ])
  }
)

it('a Stop with nothing waiting tells only the stopped turn', async () => {
  runs('m1', 'msg1', 'turn-1')
  stop()
  turn('turn-1', 'm1', STOPPED)
  await recoverySettles()
  expect(told()).toEqual([
    { outcome: 'cancelled', answerDeliveryId: 'msg1', deliveryIds: ['msg1'] }
  ])
})

it.each([
  ['ACP', () => reject('m2', neverSent)],
  ['Codex', () => reject('m2', codexRefusal())]
])('a follow-up typed in Orca stays paused in the queue (%s)', (_agent, rejected) => {
  followUpWaits(typed, true)
  stop()
  rejected()
  expect(cardState()).toBe('waiting')
})

/** A Stop lands as Turn 1 fails on its own; the follow-up's delivery id sorts ahead of msg1's. */
async function stopRacesAFailedTurn(): Promise<void> {
  followUpWaits(fromSlack('a-follow-up'), true)
  stop()
  PROVIDERS.acp()
  turn('turn-1', 'm1', { state: 'completed', outcome: 'failure' })
  await recoverySettles()
}
const TURN_FAILED = {
  outcome: 'failed',
  answerDeliveryId: 'msg1',
  deliveryIds: ['msg1'],
  failure: 'agent_error'
}
const FOLLOW_UP = {
  outcome: 'withdrawn',
  answerDeliveryId: 'msg1',
  deliveryIds: ['msg1', 'a-follow-up']
}

/** The real events transport over the journal: the outbox route, or the /replies kill switch. */
function transport(route: 'outbox' | 'replies', posts: ConnectorReplyBody[] = []) {
  const events = new ConnectorTurnEvents(dir, 'account-a', undefined, {
    journal: () => journal,
    onOwed: () => {},
    post: async (body) => {
      posts.push(body)
      return { ok: true, value: {} }
    },
    hostName: () => 'laptop'
  })
  events.useCloudFeatures(new Set(route === 'outbox' ? [CONNECTOR_REPLIES_OUTBOX_FEATURE] : []))
  events.useReplyFlush(() => {})
  return events
}
const repliesIn = (head: ReturnType<ConnectorTurnEvents['next']>) =>
  (head?.batch ?? []).flatMap((event) =>
    event.kind === 'reply'
      ? [
          {
            outcome: event.outcome,
            answerDeliveryId: event.answerDeliveryId,
            deliveryIds: event.deliveryIds,
            ...(event.failure ? { failure: event.failure.category } : {})
          }
        ]
      : []
  )

it('a turn that ends on its own while the Stop lands keeps its failure, told before the follow-up', async () => {
  await stopRacesAFailedTurn()
  expect(told()).toEqual([TURN_FAILED])
  expect(told()).toEqual([FOLLOW_UP])
})

it.each([
  [503, 'reply_not_accepted'],
  [413, 'payload_too_large'],
  [400, 'invalid_request']
])(
  'the follow-up never overtakes the turn’s own reply the cloud refused (%i)',
  async (status, error) => {
    await stopRacesAFailedTurn()
    const events = transport('outbox')
    await events.drainReplies()
    const first = events.next(1)
    expect(repliesIn(first)).toEqual([TURN_FAILED])
    events.refused(first!.stamp, { ok: false, status, error, retryAfterMs: null })
    await events.drainReplies()
    const retried = events.next(1)
    // Refused for good under this hello (400) holds it; anything else sends it again. Either way,
    // nothing names msg1 but its own reply.
    expect(repliesIn(retried)).toEqual(status === 400 ? [] : [TURN_FAILED])
    if (retried) {
      // The cloud takes it: that acceptance alone wakes the follow-up.
      events.accepted(retried.stamp)
      await vi.waitFor(() => expect(repliesIn(events.next(1))).toEqual([FOLLOW_UP]))
    }
    events.clear()
  }
)

it('a page that ends between the follow-up and the turn’s own row holds the follow-up', async () => {
  await stopRacesAFailedTurn()
  const [first] = readOwedJournalConnectorReplies(db, 'account-a', null, 1)
  expect(first).toMatchObject({ deliveryId: 'a-follow-up', heldForAnswer: true })
})

it('the /replies kill switch posts the turn’s own reply before the follow-up', async () => {
  await stopRacesAFailedTurn()
  const posts: ConnectorReplyBody[] = []
  const events = transport('replies', posts)
  await events.drainReplies()
  expect(posts.map((post) => [post.replyId, post.answerDeliveryId])).toEqual([
    [drainReplyId('msg1'), 'msg1'],
    [drainReplyId('a-follow-up'), 'msg1']
  ])
  events.clear()
})

it('a follow-up whose turn’s reply the cloud never takes goes alone once the request expired', async () => {
  await stopRacesAFailedTurn()
  const late = now + CONNECTOR_LIMITS.requestWaitMs + 1
  const followUp = readOwedJournalConnectorReplies(db, 'account-a', null, 50, late).find(
    (row) => row.deliveryId === 'a-follow-up'
  )
  expect(followUp?.heldForAnswer).toBeUndefined()
  expect(followUp?.fill?.answerDeliveryId).toBe('a-follow-up')
})

it('a message a Stop takes back before any turn is told under its own key, not an earlier stopped turn', async () => {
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

it('a turn that ended only to take a steered message covers no follow-up', async () => {
  followUpWaits(fromSlack('msg2'), true)
  turn('turn-1', 'm1', { ...STOPPED, steered: true })
  stop('turn-1')
  PROVIDERS.acp()
  await recoverySettles()
  expect(told()).toContainEqual({
    outcome: 'withdrawn',
    answerDeliveryId: 'msg2',
    deliveryIds: ['msg2']
  })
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
