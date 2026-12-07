import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  agentSessionFailureFact,
  readAgentSessionFailureFact,
  type SubmissionRejectionFact
} from '../../../shared/agent-session/failures/agent-session-failure'
import {
  connectorFailure,
  rejectedSendVerdict
} from '../../external-conversations/external-conversation-failure'
import { readJournalDomainSubmissionAttempt } from './journal-domain-submission-records'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { ensureAgentSessionAttachmentClaimTables } from '../agent-session-attachments/agent-session-attachment-claims'
import Database from '../../sqlite/sync-database'
import { readJournalConnectorReplies } from './connector-replies/journal-connector-replies-read'
import { applyJournalDomainDispatchCommand } from './journal-domain-dispatch-command'
import { journalDomainLifecycleCommit } from './journal-domain-lifecycle'
import { applyJournalDomainLifecycleDispatches } from './journal-domain-lifecycle-dispatch'
import { insertJournalDomainQueueRow, journalDomainQueueRow } from './journal-domain-queue-rows'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { applyJournalDomainSubmission } from './journal-domain-submission-admission'
import { queuedCardTurnOptions } from '../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionTargetSelection } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { codexProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionJournalIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'

// The real journal writer: a Slack-delivered send, then how its rejection settles.
const NOW = 1_800_000_000_000
const target = { sessionId: 'chat-1', epoch: 'e' }
let dir = ''
let db: Database
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-kept-rejected-'))
  db = new Database(join(dir, 'journal.db'))
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
     VALUES('workspace','chat-1','e',10,1)`
  ).run()
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const inWriter = <T>(write: () => T): T => {
  db.exec('BEGIN IMMEDIATE')
  const value = write()
  db.exec('COMMIT')
  return value
}

const fromSlack = (deliveryId: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  origin: 'connector',
  blocks: [{ type: 'text', text: 'polish the picker' }],
  connectorConversation: { source: 'slack', externalId: 'slack:T1:C1:1.2' },
  connectorDelivery: {
    account: 'account-a',
    conversation: { source: 'slack', externalId: 'slack:T1:C1:1.2' },
    deliveryId
  }
})

/** Admitted as a connector send is: a person's message (personsMessage maps to the user source). */
function send(
  messageId: string,
  body: AgentJournalMessageItem = fromSlack(messageId),
  queuedMessageId?: string
): void {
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
          source: { kind: 'user' },
          ...(queuedMessageId ? { queuedMessageId } : {})
        }
      },
      {
        identity: {
          ...target,
          workspaceId: 'workspace',
          hostId: 'host',
          agent: 'antigravity',
          providerHandle: null
        }
      },
      NOW
    )
  )
}

const rejection = (fact: SubmissionRejectionFact) =>
  agentSessionFailureWords(fact, { surface: 'rejection' })

const paused = agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
  selection: { which: 'model', model: 'Gemini 4 Neon (High)' }
})

const rejectLive = (messageId: string, fact: SubmissionRejectionFact) =>
  inWriter(() =>
    applyJournalDomainDispatchCommand(
      db,
      target,
      {
        kind: 'dispatch',
        input: { clientMessageId: messageId, fence: 1, state: 'rejected', ...rejection(fact) }
      },
      NOW + 1
    )
  )

const card = (messageId: string) => journalDomainQueueRow(db, target, messageId)?.card ?? null

it('keeps a paused connector send as exactly one returned card with no reply key', () => {
  send('d1')
  const result = rejectLive('d1', paused)
  expect(result.cards.map((row) => row.messageId)).toEqual(['d1'])
  const kept = card('d1')
  expect(kept?.state).toBe('returned')
  expect(kept?.returnedRejection?.kind).toBe('selectionUnavailableAfterSignInChange')
  expect(kept?.body.connectorDelivery).toBeUndefined()
  expect(kept?.body.connectorConversation).toEqual(fromSlack('d1').connectorConversation)
  // The other half: its request closes not_found now, with no failure, not owed to the card.
  expect(readJournalConnectorReplies(db).map((row) => [row.deliveryId, row.fill])).toEqual([
    ['d1', expect.objectContaining({ outcome: 'not_found', answerDeliveryId: 'd1' })]
  ])
  expect(readJournalConnectorReplies(db)[0]?.fill?.failure).toBeUndefined()
  const stored = readJournalDomainSubmissionAttempt(db, target, 'd1')!.submission
  expect(
    rejectedSendVerdict(stored, (send) => ({
      failure: connectorFailure(readAgentSessionFailureFact(send.rejection), 'antigravity')
    }))
  ).toEqual({ outcome: 'not_found' })
  // Settling again keeps the one card.
  rejectLive('d1', paused)
  expect(db.prepare('SELECT COUNT(*) AS n FROM journal_queue_cards').get()?.n).toBe(1)
})

it('adds no reply-outbox row when the kept card is retried', () => {
  send('d1')
  rejectLive('d1', paused)
  const before = readJournalConnectorReplies(db)
  expect(before.map((row) => row.deliveryId)).toEqual(['d1'])
  send('retry-1', card('d1')!.body)
  expect(readJournalConnectorReplies(db)).toEqual(before)
})

it('keeps no card for any other live rejection', () => {
  send('d1')
  rejectLive('d1', agentSessionFailureFact('modelUnavailable'))
  expect(card('d1')).toBeNull()
})

it('keeps a failed start’s send as sent, as before', () => {
  send('d1')
  const result = inWriter(() => {
    const commit = journalDomainLifecycleCommit(db, target)
    applyJournalDomainLifecycleDispatches(
      db,
      target,
      {
        settlementId: 's1',
        mutations: [],
        fence: 1,
        keepFailedStart: true,
        dispatches: [
          {
            clientMessageId: 'd1',
            fence: 1,
            state: 'rejected',
            ...rejection(agentSessionFailureFact('providerStartFailed'))
          }
        ]
      },
      NOW + 1,
      commit
    )
    return commit
  })
  const kept = card('d1')
  expect(kept?.state).toBe('returned')
  expect(kept?.body).toEqual(fromSlack('d1'))
  expect(kept?.position).toBe(-1)
  expect(result.coordinates).toContainEqual({ kind: 'queue', epoch: 'e', seq: 12 })
})

/** A queued card of the thread's, handed to the agent as send `sentAs`. */
function queuedCard(messageId: string, sentAs: string): void {
  const body = fromSlack(sentAs)
  inWriter(() =>
    insertJournalDomainQueueRow(db, target, {
      messageId,
      position: 0,
      body,
      fingerprint: agentSessionSendBodyFingerprint('chat-1', body),
      state: 'dispatched',
      holdReason: null,
      returnedReason: null,
      returnedRejection: null,
      consumedAs: sentAs,
      queuedAt: null,
      deliveryMode: 'queue',
      unattended: false
    })
  )
  send(sentAs, body, messageId)
}

it.each([
  ['a paused send', paused, false],
  ['another rejection', agentSessionFailureFact('modelUnavailable'), true]
])('a queued card %s consumed keeps its reply key only when not paused', (_case, fact, keeps) => {
  queuedCard('card-1', 'd1')
  rejectLive('d1', fact)
  const settled = card('card-1')
  expect(settled?.state).not.toBe('dispatched')
  expect(settled?.body.connectorDelivery !== undefined).toBe(keeps)
})

// The batch as admitJournalQueueBatch builds it (its queue-batch family id and fallback row), written
// as journal-sql-command-dispatch.ts writes a queue-batch operation.
it('a paused batch returns each card it consumed, without reply keys, and adds none of its own', () => {
  for (const id of ['card-1', 'card-2']) {
    const body = fromSlack(`${id}-delivery`)
    inWriter(() =>
      insertJournalDomainQueueRow(db, target, {
        messageId: id,
        position: id === 'card-1' ? 0 : 1,
        body,
        fingerprint: agentSessionSendBodyFingerprint('chat-1', body),
        state: 'waiting',
        holdReason: null,
        returnedReason: null,
        returnedRejection: null,
        consumedAs: null,
        queuedAt: null,
        deliveryMode: 'queue',
        unattended: false
      })
    )
  }
  const body = fromSlack('batch-delivery')
  const rows = ['card-1', 'card-2'].map((id) => journalDomainQueueRow(db, target, id)!)
  inWriter(() =>
    applyJournalDomainSubmission(
      db,
      dir,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId: 'batch-1',
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint('chat-1', body),
          fence: 1,
          handoverRecorded: true,
          origin: 'client',
          source: { kind: 'user' },
          queuedMessageId: 'queue-batch:batch-1'
        }
      },
      {
        identity: {
          ...target,
          workspaceId: 'workspace',
          hostId: 'host',
          agent: 'antigravity',
          providerHandle: null
        }
      },
      NOW,
      rows
    )
  )
  const admitted = db
    .prepare('SELECT message_id FROM journal_queue_cards ORDER BY message_id')
    .all()
  expect(admitted.map((row) => row.message_id)).toContain('queue-batch:batch-1')
  rejectLive('batch-1', paused)
  const cards = db.prepare('SELECT message_id FROM journal_queue_cards ORDER BY message_id').all()
  // Exactly the two consumed cards: no card of the batch’s own, and its queue-batch row is gone.
  expect(cards.map((row) => row.message_id)).toEqual(['card-1', 'card-2'])
  for (const id of ['card-1', 'card-2']) {
    expect(card(id)?.state).toBe('returned')
    expect(card(id)?.returnedRejection?.kind).toBe('selectionUnavailableAfterSignInChange')
    expect(card(id)?.body.connectorDelivery).toBeUndefined()
  }
})

// Retry runs on what the person picks after the pause, never on the refused model again.
it('a paused card keeps no model or effort, and keeps its other choices', () => {
  const body = fromSlack('d1')
  inWriter(() =>
    applyJournalDomainSubmission(
      db,
      dir,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId: 'd1',
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint('chat-1', body),
          fence: 1,
          handoverRecorded: true,
          origin: 'client',
          source: { kind: 'user' },
          options: { model: 'gemini-4-neon', effort: 'high', interactionMode: 'plan' }
        }
      },
      {
        identity: {
          ...target,
          workspaceId: 'workspace',
          hostId: 'host',
          agent: 'antigravity',
          providerHandle: null
        }
      },
      NOW
    )
  )
  rejectLive('d1', paused)
  expect(card('d1')?.options).toEqual({ interactionMode: 'plan' })
})

// A send's cross-agent pick is a second place the refused selection lives: a paused card keeps the
// pick's agent and permission mode, never its model or effort; a card kept as sent keeps it whole.
describe('a kept card’s pick (targetSelection)', () => {
  const PICK: StructuredAgentSessionTargetSelection = {
    agent: 'antigravity',
    permissionMode: 'plan',
    options: { model: 'gemini-4-neon', effort: 'high', thinking: 'on' }
  }

  function sendPicked(
    messageId: string,
    pick: StructuredAgentSessionTargetSelection,
    queued?: string
  ) {
    const body = fromSlack(messageId)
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
            source: { kind: 'user' },
            options: { model: 'gemini-4-neon', effort: 'high', interactionMode: 'plan' },
            targetSelection: pick,
            ...(queued ? { queuedMessageId: queued } : {})
          }
        },
        {
          identity: {
            ...target,
            workspaceId: 'workspace',
            hostId: 'host',
            agent: 'antigravity',
            providerHandle: null
          }
        },
        NOW
      )
    )
  }

  const STRIPPED = { agent: 'antigravity', permissionMode: 'plan', options: { thinking: 'on' } }

  it('keeps a paused card’s pick without model or effort, so its Retry carries no model', () => {
    sendPicked('d1', PICK)
    rejectLive('d1', paused)
    const kept = card('d1')!
    expect(kept.targetSelection).toEqual(STRIPPED)
    // The pick had options of its own, so the send's own options are not kept (main's rule).
    expect(kept.options).toBeUndefined()
    expect(queuedCardTurnOptions(kept, true, { provider: 'antigravity' })).toEqual({
      thinking: 'on'
    })
  })

  it('keeps a paused consumed card’s pick without model or effort', () => {
    const body = fromSlack('d1')
    inWriter(() =>
      insertJournalDomainQueueRow(db, target, {
        messageId: 'card-1',
        position: 0,
        body,
        fingerprint: agentSessionSendBodyFingerprint('chat-1', body),
        state: 'dispatched',
        holdReason: null,
        returnedReason: null,
        returnedRejection: null,
        consumedAs: 'd1',
        queuedAt: null,
        deliveryMode: 'queue',
        unattended: false,
        targetSelection: PICK
      })
    )
    sendPicked('d1', PICK, 'card-1')
    rejectLive('d1', paused)
    expect(card('card-1')?.targetSelection).toEqual(STRIPPED)
  })

  it('keeps an empty options key on a paused pick that held only model and effort', () => {
    sendPicked('d1', { agent: 'antigravity', options: { model: 'gemini-4-neon', effort: 'high' } })
    rejectLive('d1', paused)
    expect(card('d1')?.targetSelection).toEqual({ agent: 'antigravity', options: {} })
  })

  // An empty pick decides on its own (no options); only a missing one falls back to the card's.
  it('keeps an empty pick empty on a paused send, so its Retry never falls back to the card’s options', () => {
    sendPicked('d1', { agent: 'antigravity', options: {} })
    rejectLive('d1', paused)
    const kept = card('d1')!
    expect(kept.targetSelection).toEqual({ agent: 'antigravity', options: {} })
    expect(kept.options).toEqual({ interactionMode: 'plan' })
    expect(queuedCardTurnOptions(kept, true, { provider: 'antigravity' })).toBeUndefined()
  })

  it('keeps an empty options key on a paused consumed card whose pick held only model and effort', () => {
    const body = fromSlack('d1')
    const pick = {
      agent: 'antigravity' as const,
      options: { model: 'gemini-4-neon', effort: 'high' }
    }
    inWriter(() =>
      insertJournalDomainQueueRow(db, target, {
        messageId: 'card-1',
        position: 0,
        body,
        fingerprint: agentSessionSendBodyFingerprint('chat-1', body),
        state: 'dispatched',
        holdReason: null,
        returnedReason: null,
        returnedRejection: null,
        consumedAs: 'd1',
        queuedAt: null,
        deliveryMode: 'queue',
        unattended: false,
        options: { interactionMode: 'plan' },
        targetSelection: pick
      })
    )
    sendPicked('d1', pick, 'card-1')
    rejectLive('d1', paused)
    const settled = card('card-1')!
    expect(settled.targetSelection).toEqual({ agent: 'antigravity', options: {} })
    expect(queuedCardTurnOptions(settled, true, { provider: 'antigravity' })).toBeUndefined()
  })

  it('keeps a failed start’s pick whole and omits its own options, as main does', () => {
    sendPicked('d1', PICK)
    inWriter(() => {
      const commit = journalDomainLifecycleCommit(db, target)
      applyJournalDomainLifecycleDispatches(
        db,
        target,
        {
          settlementId: 's1',
          mutations: [],
          fence: 1,
          keepFailedStart: true,
          dispatches: [
            {
              clientMessageId: 'd1',
              fence: 1,
              state: 'rejected',
              ...rejection(agentSessionFailureFact('providerStartFailed'))
            }
          ]
        },
        NOW + 1,
        commit
      )
    })
    expect(card('d1')?.targetSelection).toEqual(PICK)
    expect(card('d1')?.options).toBeUndefined()
  })
})

// A card keeping its send's own options records the agent they were for (optionsAgent), so a chat
// that has since moved to another agent drops them. A paused card records it only with the options
// it still keeps once model and effort are stripped.
describe('a kept card’s optionsAgent', () => {
  function sendAs(
    messageId: string,
    who: Pick<AgentSessionJournalIdentity, 'agent' | 'providerHandle'>,
    options: Record<string, string>,
    pick?: StructuredAgentSessionTargetSelection
  ) {
    const body = fromSlack(messageId)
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
            source: { kind: 'user' },
            options,
            ...(pick ? { targetSelection: pick } : {})
          }
        },
        { identity: { ...target, workspaceId: 'workspace', hostId: 'host', ...who } },
        NOW
      )
    )
  }

  function failStart(messageId: string) {
    inWriter(() => {
      const commit = journalDomainLifecycleCommit(db, target)
      applyJournalDomainLifecycleDispatches(
        db,
        target,
        {
          settlementId: `s-${messageId}`,
          mutations: [],
          fence: 1,
          keepFailedStart: true,
          dispatches: [
            {
              clientMessageId: messageId,
              fence: 1,
              state: 'rejected',
              ...rejection(agentSessionFailureFact('providerStartFailed'))
            }
          ]
        },
        NOW + 1,
        commit
      )
    })
  }

  const OPTIONS = { model: 'gpt-6', effort: 'high', interactionMode: 'plan' }

  it.each([
    ['an opaque handle', { agent: 'claude' as const, providerHandle: null }, 'claude'],
    [
      'a typed handle',
      { agent: 'codex' as const, providerHandle: codexProviderHandle('t-1') },
      'codex'
    ]
  ])('keeps a failed start’s options with the agent of %s', (_case, who, agent) => {
    sendAs('d1', who, OPTIONS)
    failStart('d1')
    const kept = card('d1')!
    expect(kept.options).toEqual(OPTIONS)
    expect(kept.optionsAgent).toBe(agent)
    expect(queuedCardTurnOptions(kept, true, { provider: agent })).toEqual(OPTIONS)
    expect(queuedCardTurnOptions(kept, true, { provider: 'antigravity' })).toBeUndefined()
  })

  const PICK = { agent: 'antigravity' as const, permissionMode: 'plan' }
  const AGY = { agent: 'antigravity' as const, providerHandle: null }

  it('keeps a paused card’s optionsAgent only with the options left after model and effort', () => {
    sendAs('d1', AGY, { model: 'gemini-4-neon', effort: 'high', interactionMode: 'plan' }, PICK)
    rejectLive('d1', paused)
    const kept = card('d1')!
    expect(kept.options).toEqual({ interactionMode: 'plan' })
    expect(kept.optionsAgent).toBe('antigravity')
    expect(kept.targetSelection).toEqual(PICK)

    sendAs('d2', AGY, { model: 'gemini-4-neon', effort: 'high' }, PICK)
    rejectLive('d2', paused)
    const bare = card('d2')!
    expect(bare.options).toBeUndefined()
    expect(bare.optionsAgent).toBeUndefined()
    expect(bare.targetSelection).toEqual(PICK)
  })
})
