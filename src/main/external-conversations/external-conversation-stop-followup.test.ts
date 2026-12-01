import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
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
  replyEventsOf,
  type ConnectorReplyCutJournal
} from '../connector-cloud/connector-reply-outbox'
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

const turn = (state: 'running' | 'interrupted') =>
  inWriter(() =>
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity: { provider: 'claude', sessionId: 'chat-1', uuid: 'turn-1' },
        body: {
          kind: 'turn',
          turnId: 'turn-1',
          state,
          ...(state === 'interrupted' ? { outcome: 'cancellation' as const } : {}),
          startedAt: NOW,
          userItemId: agentJournalSubmissionKey('m1')
        },
        options: { turnScope: { kind: 'thread' }, fence: 1 }
      },
      now++
    )
  )

function msg1Runs(): void {
  admit('m1', fromSlack('msg1'))
  inWriter(() =>
    applyJournalDomainDispatch(
      db,
      target,
      {
        kind: 'dispatch',
        input: { clientMessageId: 'm1', fence: 1, state: 'accepted', providerIdentity: null }
      },
      now++
    )
  )
  turn('running')
}

/** msg1 runs its turn; msg2 arrives from the same thread as a steer card the delivery loop takes. */
function followUpWaits(body: AgentJournalMessageItem, handedOver: boolean): void {
  msg1Runs()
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
    inWriter(() =>
      applyJournalDomainDispatch(
        db,
        target,
        {
          kind: 'dispatch',
          input: {
            clientMessageId: 'm2',
            fence: 1,
            state: 'pending',
            turnScope: { kind: 'thread' }
          }
        },
        now++
      )
    )
  }
}

const stop = () =>
  inWriter(() =>
    applyJournalDomainControlCommand(
      db,
      target,
      { kind: 'stop-accept', event: { reason: 'user-stop' }, fence: 1, liveTurnId: null },
      {},
      now++
    )
  )

const cancelled = agentSessionFailureWords(agentSessionFailureFact('cancelled'), {
  surface: 'rejection'
})
// How each agent drops the follow-up it held when the Stop lands.
const PROVIDERS = {
  // ACP without steering holds it in memory and rejects it as never sent.
  acp: () =>
    inWriter(() =>
      applyJournalDomainDispatch(
        db,
        target,
        {
          kind: 'dispatch',
          input: {
            clientMessageId: 'm2',
            fence: 1,
            state: 'rejected',
            ...agentSessionFailureWords(
              agentSessionFailureFact('cancelled', { neverReachedAgent: true }),
              { surface: 'rejection' }
            )
          }
        },
        now++
      )
    ),
  // Claude settles the queued input its interrupt cancelled as unrun.
  claude: () =>
    inWriter(() =>
      applyJournalDomainDispatch(
        db,
        target,
        {
          kind: 'late-dispatch',
          input: { clientMessageId: 'm2', fence: 1, state: 'rejected', unrun: true, ...cancelled }
        },
        now++
      )
    ),
  // Codex: the Stop lands before turn/steer is sent; the Stop's own withdrawal rejects it.
  codex: null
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

/** The stopped turn ends; reply recovery settles the chat over its real journal. */
async function turnEndsAndRecoverySettles(): Promise<void> {
  turn('interrupted')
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

const owedEvents = () =>
  replyEventsOf(
    readOwedJournalConnectorReplies(db, 'account-a', null, 50).flatMap((row) =>
      row.fill ? [{ ...row, fill: row.fill }] : []
    )
  )
const cardState = () => journalDomainQueueRow(db, target, 'card-2')?.card.state

it.each(Object.entries(PROVIDERS))(
  '%s: a Stop takes the waiting thread follow-up out of the queue under the one stopped notice',
  async (_provider, reject) => {
    followUpWaits(fromSlack('msg2'), reject !== null)
    stop()
    reject?.()
    expect(cardState()).toBe('withdrawn')
    // Told with the stopped turn's own end, never ahead of it.
    expect(owedEvents()).toEqual([])
    await turnEndsAndRecoverySettles()
    const events = owedEvents()
    expect(events).toEqual([
      expect.objectContaining({
        outcome: 'cancelled',
        answerDeliveryId: 'msg1',
        deliveryIds: ['msg1', 'msg2']
      })
    ])
    expect(events[0]?.failure).toBeUndefined()
  }
)

it('a Stop with nothing waiting tells only the stopped turn', async () => {
  msg1Runs()
  stop()
  await turnEndsAndRecoverySettles()
  expect(owedEvents().map(({ outcome, deliveryIds }) => ({ outcome, deliveryIds }))).toEqual([
    { outcome: 'cancelled', deliveryIds: ['msg1'] }
  ])
})

it('a follow-up typed in Orca stays paused in the queue', async () => {
  followUpWaits(typed, true)
  stop()
  PROVIDERS.acp()
  expect(cardState()).toBe('waiting')
})
