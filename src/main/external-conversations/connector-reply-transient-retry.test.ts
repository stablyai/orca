import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalConnectorClaim } from '../../shared/agent-session/journal/agent-journal-bot-message-fields'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import {
  cutJournalConnectorReplies,
  fillJournalConnectorReplies,
  recutJournalConnectorReplies,
  releaseJournalConnectorClaim,
  sentJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import {
  readJournalConnectorReplies,
  readOwedJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { readJournalDomainDispatchItem } from '../native-chat/agent-session-journal/journal-domain-dispatch-placement'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/journal-domain-schema'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import Database from '../sqlite/sync-database'
import type { ConnectorReplyCutJournal } from '../connector-cloud/connector-reply-outbox'
import { conversationReplyFill } from './external-conversation-reply-fill'
import { ConnectorReplyRecovery } from './external-conversation-reply-recovery'
import type { ConnectorRetryDeps } from './external-conversation-reply-retries'
import {
  CONNECTOR_RETRY_DELAYS_MS,
  CONNECTOR_RETRY_WINDOW_MS
} from './external-conversation-reply-retry'

// Item 1231: a connector request a transient failure would end is retried, bounded, before its end
// is final. One case per failure kind of the inventory; a real journal file, fake clock.

const NOW = 1_800_000_000_000
const SLACK = { source: 'slack', externalId: 'slack:T1:C1:1.2' }
const target = { sessionId: 'chat-1', epoch: 'e' }
const facts = {
  identity: {
    sessionId: 'chat-1',
    workspaceId: 'workspace',
    hostId: 'host',
    agent: 'claude' as const,
    providerHandle: null
  }
}

let dir = ''
const opened: Database[] = []
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  dir = mkdtempSync(join(tmpdir(), 'orca-reply-retry-'))
})
afterEach(() => {
  vi.useRealTimers()
  for (const db of opened.splice(0)) {
    try {
      db.close()
    } catch {
      // Already closed.
    }
  }
  rmSync(dir, { recursive: true, force: true })
})

function openJournal() {
  const db = new Database(join(dir, 'journal.db'))
  opened.push(db)
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(
    `INSERT OR IGNORE INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
     VALUES('workspace','chat-1','e',10,1)`
  ).run()
  const journal: ConnectorReplyCutJournal = {
    read: async (sessionId) =>
      readJournalConnectorReplies(db).filter(
        (row) => sessionId === undefined || row.sessionId === sessionId
      ),
    readOwed: async (account, after, limit) =>
      readOwedJournalConnectorReplies(db, account, after, limit),
    fillOutcomes: async (fills) => fillJournalConnectorReplies(db, fills, NOW) > 0,
    sent: async (keys) => sentJournalConnectorReplies(db, keys, NOW),
    cut: async (rows) => cutJournalConnectorReplies(db, rows) > 0,
    recut: async (claim, cut, failure) => recutJournalConnectorReplies(db, claim, cut, failure) > 0,
    releaseClaim: async (claim) => releaseJournalConnectorClaim(db, claim) > 0
  }
  return { db, journal }
}

function admit(db: Database.Database, messageId: string, body: AgentJournalMessageItem): void {
  db.exec('BEGIN IMMEDIATE')
  try {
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
        }
      },
      facts,
      NOW
    )
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

const asked = (deliveryId: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'fix it' }],
  connectorDelivery: { account: 'account-a', conversation: SLACK, deliveryId }
})

function submissionOf(
  messageId: string,
  fields: Partial<AgentJournalSubmission> = {}
): AgentJournalSubmission {
  return {
    clientMessageId: messageId,
    fence: 1,
    payloadFingerprint: messageId,
    dispatchState: 'accepted',
    providerItemId: null,
    reason: null,
    submittedAt: NOW,
    resolvedAt: NOW,
    ...fields
  }
}

/** A send the host rejected before it handed it over, its text kept as a card of its own id. */
const keptRejection = (messageId: string, kind: string, fields: Partial<AgentJournalSubmission> = {}) =>
  submissionOf(messageId, {
    dispatchState: 'rejected',
    rejection: { kind },
    handoverRecorded: true,
    keptAsQueuedMessageId: messageId,
    ...fields
  })

type Sent = { kind: 'card' | 'continue'; subject: string; operationId: string }

function start(options: { resume?: boolean; retry?: boolean; previous?: Database } = {}) {
  options.previous?.close()
  const { db, journal } = openJournal()
  let items: AgentJournalRenderItem[] = []
  let submissions: AgentJournalSubmission[] = []
  const observers: (() => void)[] = []
  const sent: Sent[] = []
  const chat = {
    conversation: async () => ({}),
    journalReads: async () => ({
      operationWindow: async () => ({
        snapshot: { sessionId: 'chat-1', cursor: { epoch: 'e', sequence: 99 }, items, submissions },
        complete: true
      }),
      canonicalItemIds: async (ids: readonly string[]) =>
        ids.map((itemId) => ({ itemId, canonicalItemId: itemId }))
    }),
    observeJournalPublications: (_sessionId: string, observer: () => void) => {
      observers.push(observer)
      return () => observers.splice(observers.indexOf(observer), 1)
    }
  }
  let sendCard: ConnectorRetryDeps['sendCard'] = async (_sessionId, cardId, operationId) => {
    sent.push({ kind: 'card', subject: cardId, operationId })
  }
  const claims: AgentJournalConnectorClaim[] = []
  const retry: ConnectorRetryDeps = {
    continueCuts: () => options.resume !== false,
    sendCard: (...args) => sendCard(...args),
    sendContinuation: async (_sessionId, claim, operationId) => {
      claims.push(claim)
      sent.push({ kind: 'continue', subject: claim.cutTurnId, operationId })
    }
  }
  const recovery = new ConnectorReplyRecovery({
    journal: () => journal,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recovery calls only these chat members.
    chat: () => chat as never,
    hasSession: () => true,
    isBot: () => false,
    agentOf: () => 'claude',
    fillTurn: conversationReplyFill(
      () => journal,
      () => {}
    ),
    filled: () => {},
    continuationsSettled: Promise.resolve(),
    ...(options.retry === false ? {} : { retry })
  })
  const message = (messageId: string, extra: Partial<AgentJournalRenderItem> = {}) => ({
    ...readJournalDomainDispatchItem(db, target, agentJournalSubmissionKey(messageId))!.item,
    ...extra
  })
  const turn = (
    key: string,
    openerItemId: string,
    state: 'completed' | 'interrupted',
    outcome?: 'success' | 'failure',
    sequence = 50
  ): AgentJournalRenderItem => ({
    itemId: key,
    revision: 1,
    sequence,
    observedAt: NOW,
    body: {
      kind: 'turn',
      turnId: `provider-${key}`,
      state,
      ...(outcome ? { outcome } : {}),
      userItemId: openerItemId,
      startedAt: NOW - 10_000,
      completedAt: NOW
    }
  })
  return {
    db,
    recovery,
    sent,
    claims,
    message,
    turn,
    failSends: (error: Error) => {
      sendCard = async () => {
        throw error
      }
    },
    show: (next: AgentJournalRenderItem[], nextSubmissions: AgentJournalSubmission[] = []) => {
      items = next
      submissions = nextSubmissions
    },
    items: () => items,
    outcome: () => {
      const row = readJournalConnectorReplies(db)[0]
      return row?.fill
        ? { outcome: row.fill.outcome, category: row.fill.failure?.category }
        : { outcome: null }
    },
    publish: async (ms = 2_000) => {
      observers.forEach((observer) => observer())
      await vi.advanceTimersByTimeAsync(ms)
    }
  }
}

describe('a send a start timeout or a restart rejected before the agent got it (kept as a card)', () => {
  for (const kind of ['hostStopped', 'hostRestarted', 'startFailed', 'providerStartFailed']) {
    it(`sends the kept card again after a minute, then waits on its turn (${kind})`, async () => {
      const p = start()
      admit(p.db, 'm1', asked('d1'))
      p.show([p.message('m1')], [keptRejection('m1', kind)])
      await p.recovery.boot()
      expect(p.outcome()).toEqual({ outcome: null })
      expect(p.sent).toEqual([])
      await vi.advanceTimersByTimeAsync(CONNECTOR_RETRY_DELAYS_MS[0]! + 2_000)
      expect(p.sent).toEqual([{ kind: 'card', subject: 'm1', operationId: expect.any(String) }])
      // The card's handoff is on its way: its own turn answers the row.
      p.show(p.items(), [
        keptRejection('m1', kind),
        submissionOf('h1', { queuedMessageId: 'm1', dispatchState: 'pending' })
      ])
      await p.publish()
      expect(p.outcome()).toEqual({ outcome: null })
      expect(p.sent).toHaveLength(1)
    })
  }

  it('stops after two automatic sends and fails with the last rejection', async () => {
    const p = start()
    admit(p.db, 'm1', asked('d1'))
    const original = keptRejection('m1', 'hostStopped', { resolvedAt: NOW })
    p.show([p.message('m1')], [original])
    await p.recovery.boot()
    await vi.advanceTimersByTimeAsync(CONNECTOR_RETRY_DELAYS_MS[0]! + 2_000)
    const first = keptRejection('h1', 'hostStopped', {
      queuedMessageId: 'm1',
      keptAsQueuedMessageId: 'm1',
      submittedAt: NOW + 61_000,
      resolvedAt: NOW + 61_000
    })
    p.show(p.items(), [original, first])
    await p.publish()
    expect(p.sent).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(CONNECTOR_RETRY_DELAYS_MS[1]!)
    expect(p.sent).toHaveLength(2)
    expect(new Set(p.sent.map((send) => send.operationId)).size).toBe(2)
    const second = { ...first, clientMessageId: 'h2', submittedAt: NOW + 400_000 }
    p.show(p.items(), [original, first, second])
    await p.publish()
    expect(p.sent).toHaveLength(2)
    expect(p.outcome()).toEqual({ outcome: 'failed', category: 'agent_error' })
  })

  it('counts attempts from the journal, so a restart does not send a third time', async () => {
    const before = start()
    admit(before.db, 'm1', asked('d1'))
    const after = start({ previous: before.db })
    const handoff = (id: string, at: number) =>
      keptRejection(id, 'hostRestarted', { queuedMessageId: 'm1', submittedAt: at, resolvedAt: at })
    after.show(
      [after.message('m1')],
      [keptRejection('m1', 'hostRestarted'), handoff('h1', NOW + 1), handoff('h2', NOW + 2)]
    )
    await after.recovery.boot()
    await vi.advanceTimersByTimeAsync(CONNECTOR_RETRY_WINDOW_MS)
    expect(after.sent).toEqual([])
    expect(after.outcome()).toEqual({ outcome: 'failed', category: 'agent_error' })
  })

  it('does not retry a send that may have reached the agent (handed over, then lost)', async () => {
    const p = start()
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1')], [keptRejection('m1', 'notDelivered', { handedOverAt: NOW - 1 })])
    await p.recovery.boot()
    await vi.advanceTimersByTimeAsync(CONNECTOR_RETRY_WINDOW_MS)
    expect(p.sent).toEqual([])
    expect(p.outcome()).toEqual({ outcome: 'failed', category: 'agent_error' })
  })

  it('never retries sign-in, setup or the request’s own refusals', async () => {
    for (const [kind, category] of [
      ['notSignedIn', 'signed_out'],
      ['cliMissing', 'not_set_up'],
      ['attachmentInvalid', 'agent_error']
    ] as const) {
      const p = start()
      admit(p.db, `m-${kind}`, asked(`d-${kind}`))
      p.show([p.message(`m-${kind}`)], [keptRejection(`m-${kind}`, kind)])
      await p.recovery.boot()
      await vi.advanceTimersByTimeAsync(CONNECTOR_RETRY_DELAYS_MS[0]! + 2_000)
      expect(p.sent).toEqual([])
      expect(p.outcome()).toEqual({ outcome: 'failed', category })
      p.db.close()
      rmSync(join(dir, 'journal.db'), { force: true })
    }
  })

  it('ends a failure older than the retry window at once', async () => {
    const p = start()
    admit(p.db, 'm1', asked('d1'))
    const old = NOW - CONNECTOR_RETRY_WINDOW_MS - 1
    p.show([p.message('m1')], [keptRejection('m1', 'hostStopped', { resolvedAt: old })])
    await p.recovery.boot()
    expect(p.sent).toEqual([])
    expect(p.outcome()).toEqual({ outcome: 'failed', category: 'agent_error' })
  })

  it('does not send again after a send that threw left nothing in the journal', async () => {
    const p = start()
    p.failSends(new Error('host busy'))
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1')], [keptRejection('m1', 'hostStopped')])
    await p.recovery.boot()
    await vi.advanceTimersByTimeAsync(CONNECTOR_RETRY_DELAYS_MS[0]! + 4_000)
    expect(p.outcome()).toEqual({ outcome: 'failed', category: 'agent_error' })
  })

  it('without retries installed ends at once, as before', async () => {
    const p = start({ retry: false })
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1')], [keptRejection('m1', 'hostStopped')])
    await p.recovery.boot()
    expect(p.outcome()).toEqual({ outcome: 'failed', category: 'agent_error' })
  })
})

describe('a turn a restart cut that no launch continuation took', () => {
  it('continues it with a claim after a minute, when Resume work on restart is on', async () => {
    const p = start()
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1'), p.turn('item:t1', agentJournalSubmissionKey('m1'), 'interrupted')])
    await p.recovery.boot()
    expect(p.outcome()).toEqual({ outcome: null })
    await vi.advanceTimersByTimeAsync(CONNECTOR_RETRY_DELAYS_MS[0]! + 2_000)
    expect(p.sent.map((send) => send.kind)).toEqual(['continue'])
    expect(p.claims[0]?.origin.map((stamp) => stamp.deliveryId)).toEqual(['d1'])
  })

  it('closes it as interrupted at once with the setting off', async () => {
    const p = start({ resume: false })
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1'), p.turn('item:t1', agentJournalSubmissionKey('m1'), 'interrupted')])
    await p.recovery.boot()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(p.sent).toEqual([])
    expect(p.outcome()).toEqual({ outcome: 'interrupted', category: undefined })
  })

  it('stops once two continuations named the request', async () => {
    const p = start()
    admit(p.db, 'm1', asked('d1'))
    const origin = [{ account: 'account-a', conversation: SLACK, deliveryId: 'd1' }]
    const continuation = (id: string): AgentJournalRenderItem => ({
      itemId: agentJournalSubmissionKey(id),
      revision: 0,
      sequence: 40,
      observedAt: NOW,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Continue.' }],
        connectorClaim: { cutTurnId: 'x', cutKind: 'restart', origin }
      }
    })
    p.show([
      p.message('m1'),
      p.turn('item:t1', agentJournalSubmissionKey('m1'), 'interrupted'),
      continuation('c1'),
      continuation('c2')
    ])
    await p.recovery.boot()
    await vi.advanceTimersByTimeAsync(CONNECTOR_RETRY_WINDOW_MS)
    expect(p.sent).toEqual([])
    expect(p.outcome()).toEqual({ outcome: 'interrupted', category: undefined })
  })
})

describe('a request handed into a running turn (Claude records no steer)', () => {
  const steered = (p: ReturnType<typeof start>) =>
    p.message('m1', { sequence: 60, turnScope: { kind: 'turn', turnItemId: 'item:t1' } })

  it('is answered together with that turn, even after a restart', async () => {
    const p = start()
    admit(p.db, 'm0', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'mail' }] })
    admit(p.db, 'm1', asked('d1'))
    p.show(
      [p.message('m0'), p.turn('item:t1', agentJournalSubmissionKey('m0'), 'completed', 'success'), steered(p)],
      // Accepted by an earlier process: before, it read "Lost track".
      [submissionOf('m1', { submittedAt: NOW - 3_600_000, handoverRecorded: true, handedOverAt: NOW - 5_000 })]
    )
    await p.recovery.boot()
    expect(p.outcome()).toEqual({ outcome: 'unattributed', category: undefined })
  })

  it('fails with that turn’s failure when the turn failed', async () => {
    const p = start()
    admit(p.db, 'm0', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'mail' }] })
    admit(p.db, 'm1', asked('d1'))
    p.show(
      [p.message('m0'), p.turn('item:t1', agentJournalSubmissionKey('m0'), 'completed', 'failure'), steered(p)],
      [submissionOf('m1', { handoverRecorded: true, handedOverAt: NOW - 5_000 })]
    )
    await p.recovery.boot()
    expect(p.outcome()).toEqual({ outcome: 'failed', category: 'agent_error' })
  })

  it('stays owed while still queued, whatever turn its placement names', async () => {
    const p = start()
    admit(p.db, 'm0', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'mail' }] })
    admit(p.db, 'm1', asked('d1'))
    p.show(
      [p.message('m0'), p.turn('item:t1', agentJournalSubmissionKey('m0'), 'completed', 'success'), steered(p)],
      [submissionOf('m1', { dispatchState: 'pending', handoverRecorded: true })]
    )
    await p.recovery.boot()
    expect(p.outcome()).toEqual({ outcome: null })
  })
})
