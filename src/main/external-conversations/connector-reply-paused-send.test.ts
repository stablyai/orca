import { describe, expect, it, vi } from 'vitest'
import {
  agentSessionFailureFact,
  type SubmissionRejectionFact
} from '../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalConnectorClaim } from '../../shared/agent-session/journal/agent-journal-bot-message-fields'
import { readJournalConnectorReplies } from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { applyJournalDomainDispatchCommand } from '../native-chat/agent-session-journal/journal-domain-dispatch-command'
import { journalDomainQueueRow } from '../native-chat/agent-session-journal/journal-domain-queue-rows'
import type Database from '../sqlite/sync-database'
import { replyEventsOf } from '../connector-cloud/connector-reply-outbox'
import type { EmptyRetrySend } from './external-conversation-reply-empty-retry'
import { endRepliedTurn, retryAskerOf, type ChatTurnEnd } from './external-conversation-turn-ends'
import type { EndedChatTurn } from './external-conversation-ended-turn'
import { rejectedSendVerdict } from './external-conversation-failure'
import {
  LIMIT,
  NOW,
  SLACK,
  admit,
  asked,
  installReplyMatrix,
  start,
  stampOf,
  submissionOf,
  target
} from './connector-reply-matrix.test-fixture'

// A Slack request whose send the pause refused before it reached the agent (its model is gone after
// the agent's sign-in changed), over the real journal writer, fill and recovery. On every server the
// request closes not_found with no failure, ends no turn, and is answered by nothing else.

installReplyMatrix()

const PAUSED = agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
  selection: { which: 'model', model: 'Gemini 4 Neon' }
})

/** The dispatch the pause rejected, as the delivery loop records it. */
function rejectPaused(
  db: Database.Database,
  messageId: string,
  fact: SubmissionRejectionFact = PAUSED
) {
  db.exec('BEGIN IMMEDIATE')
  applyJournalDomainDispatchCommand(
    db,
    target,
    {
      kind: 'dispatch',
      input: {
        clientMessageId: messageId,
        fence: 1,
        state: 'rejected',
        ...agentSessionFailureWords(fact, { surface: 'rejection' })
      }
    },
    NOW + 1
  )
  db.exec('COMMIT')
}

const pausedSubmission = (messageId: string) =>
  submissionOf(messageId, {
    dispatchState: 'rejected',
    ...agentSessionFailureWords(PAUSED, { surface: 'rejection' })
  })

/** The refused send's live end as the turn-end watch hands it over; `steeredInto` is a running turn
 *  the thread was told of. */
async function refusedEnd(messageId: string, steeredInto: number | null) {
  const emit = vi.fn()
  const settle = vi.fn()
  const end = {
    ended: { kind: 'turn-ended', turnId: steeredInto, at: NOW + 2 },
    news: { sessionId: 'chat-1', outcome: 'failure', failure: PAUSED, pausedBeforeAgent: true },
    agent: 'antigravity',
    emit,
    turnFor: () => (steeredInto === null ? {} : { turnId: steeredInto }),
    workersChecked: async () => {},
    current: () => true,
    leave: { settle }
  }
  const turn = {
    turnItemId: agentJournalSubmissionKey(messageId),
    stamps: [stampOf('d1')],
    failure: PAUSED
  }
  const link = { source: 'slack', externalId: SLACK.externalId, sessionId: 'chat-1' }
  const told = await endRepliedTurn(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the end reads only these members.
    end as unknown as ChatTurnEnd,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the end reads only stamps, failure and its item.
    turn as unknown as EndedChatTurn,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the end reads only source, externalId and bot.
    link as never,
    async () => [],
    async () => ({ covered: new Set([SLACK.externalId]), paused: false })
  )
  return { told, emit, settle }
}

describe('a Slack request the pause refused before it reached the agent', () => {
  it('closes not_found with no failure on the wire, keeps the card, and ends no turn (R4, R6)', async () => {
    const p = start()
    admit(p.db, 'm1', asked('d1'))
    rejectPaused(p.db, 'm1')
    expect(p.outcomes()).toEqual({ d1: { outcome: 'not_found', head: 'd1' } })
    // The person's message waits as a card that answers in Orca only.
    const card = journalDomainQueueRow(p.db, target, 'm1')?.card
    expect(card?.state).toBe('returned')
    expect(card?.body.connectorDelivery).toBeUndefined()
    // What any server receives: a not_found reply with no failure category at all.
    const filled = readJournalConnectorReplies(p.db).filter((row) => row.fill !== undefined)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: filtered to filled rows.
    const events = replyEventsOf(filled as Parameters<typeof replyEventsOf>[0])
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ outcome: 'not_found' })
    expect(JSON.stringify(events)).not.toMatch(/failure|model_unavailable/)
    // Its refused end tells nothing: not its own, and not a turn it was steered into.
    for (const steeredInto of [null, NOW - 5_000]) {
      const { told, emit, settle } = await refusedEnd('m1', steeredInto)
      expect(told).toBe('told')
      expect(emit).not.toHaveBeenCalled()
      expect(settle).toHaveBeenCalledWith()
    }
    // A restart changes nothing: recovery agrees with what the rejection closed.
    const again = start({ continuationsSettled: Promise.resolve() })
    again.show([again.message('m1')], [pausedSubmission('m1')])
    await again.recovery.boot()
    expect(again.outcomes()).toEqual({ d1: { outcome: 'not_found', head: 'd1' } })
  })

  it('has recovery close a row the rejection left open the same way', async () => {
    const p = start({ continuationsSettled: Promise.resolve() })
    admit(p.db, 'm1', asked('d1'))
    // An older build's rejection, which closed nothing: recovery is the backstop.
    p.show([p.message('m1')], [pausedSubmission('m1')])
    await p.recovery.boot()
    expect(p.outcomes()).toEqual({ d1: { outcome: 'not_found', head: 'd1' } })
    expect(rejectedSendVerdict(pausedSubmission('m1'), () => ({ failure: LIMIT }))).toEqual({
      outcome: 'not_found'
    })
  })

  it('answers nothing else: the card’s Retry and a later ask each keep their own request (R1, R5)', async () => {
    const p = start()
    admit(p.db, 'm1', asked('d1'))
    rejectPaused(p.db, 'm1')
    // The card's Retry carries no reply key, so it adds no row and fills none.
    const retried = journalDomainQueueRow(p.db, target, 'm1')!.card.body
    admit(p.db, 'retry-1', retried)
    // The same question asked again in Slack is a new delivery with its own row.
    admit(p.db, 'm2', asked('d2'))
    expect(p.outcomes()).toEqual({
      d1: { outcome: 'not_found', head: 'd1' },
      d2: { outcome: null }
    })
  })
})

describe('a usage-limit continue the pause refused (R2)', () => {
  const continueBody = (claim: AgentJournalConnectorClaim): AgentJournalMessageItem => ({
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Continue.' }],
    connectorClaim: claim
  })

  it('closes every row of its cut not_found, claimed and already cut, never with the old limit', async () => {
    const p = start({
      continuationsSettled: Promise.resolve(),
      usageLimitDisposition: async () => 'pending'
    })
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1'), ...p.turn('item:t1', 'm1', 'failed')])
    await p.limited('item:t1', 'm1', [stampOf('d1')])
    const claim = await p.recovery.claimFor('chat-1', { turnId: 'item:t1', kind: 'usage_limit' })
    admit(p.db, 'c1', continueBody(claim!))
    // A row the cut owes but the continue never claimed (cut after its admission).
    admit(p.db, 'm2', asked('d2'))
    await p.journal.cut({
      keys: [{ account: 'account-a', deliveryId: 'd2' }],
      cut: { turnId: 'item:t1', kind: 'usage_limit' },
      failure: LIMIT
    })
    rejectPaused(p.db, 'c1')
    expect(p.outcomes()).toEqual({
      d1: { outcome: 'not_found', head: 'd1' },
      d2: { outcome: 'not_found', head: 'd2' }
    })
  })
})

describe('a hidden empty-turn retry the pause refused', () => {
  const call = {
    kind: 'tool-call',
    name: 'Read',
    input: { file_path: 'a' },
    state: 'completed'
  } as const
  const tool = (key: string, at: number): AgentJournalRenderItem => ({
    itemId: `tool-${key}`,
    revision: 1,
    sequence: at,
    observedAt: at,
    body: call,
    turnScope: { kind: 'turn', turnItemId: key }
  })

  it('keeps the held answer: the held turn’s own words answer, as if never asked', async () => {
    const asks: AgentJournalMessageItem[] = []
    const send: EmptyRetrySend = async (_id, body) => {
      asks.push(body)
      return 'accepted'
    }
    const p = start({ bot: true, continuationsSettled: Promise.resolve(), retry: { send } })
    admit(p.db, 'm1', asked('d1'))
    const said = p.turn('item:t1', 'm1', 'completed', 'Here it is.')
    p.show([p.message('m1'), ...said.slice(0, 1), tool('item:t1', 60), ...said.slice(1)])
    const stamps = [stampOf('d1')]
    await p.fillTurn({
      sessionId: 'chat-1',
      stamps,
      prose: '',
      bot: true,
      links: [],
      ...retryAskerOf(asked('d1'), stamps),
      turnItemId: 'item:t1',
      openerItemId: agentJournalSubmissionKey('m1'),
      outcome: 'success',
      toolsRan: false,
      turnStartedAt: NOW,
      live: true
    })
    expect(asks).toHaveLength(1)
    admit(p.db, 'r1', asks[0]!)
    rejectPaused(p.db, 'r1')
    // Left to recovery, which reads the held turn's words.
    expect(p.outcomes()).toEqual({ d1: { outcome: null } })
    p.show([...p.items(), p.message('r1')], [pausedSubmission('r1')])
    await p.recovery.boot()
    expect(p.outcomes()).toEqual({ d1: { outcome: 'answered', prose: 'Here it is.', head: 'd1' } })
  })
})

describe('a person’s Continue the pause refused (B3)', () => {
  it('keeps its card with no claim, so a Retry claims nothing and is never the thread’s', async () => {
    const p = start({
      continuationsSettled: Promise.resolve(),
      usageLimitDisposition: async () => 'pending'
    })
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1'), ...p.turn('item:t1', 'm1', 'failed')])
    await p.limited('item:t1', 'm1', [stampOf('d1')])
    const claim = await p.recovery.claimFor('chat-1', { turnId: 'item:t1', kind: 'usage_limit' })
    // The person's Continue (a personal send, so its card is kept), paused before it ran.
    admit(p.db, 'c1', {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Continue.' }],
      connectorClaim: claim!
    })
    rejectPaused(p.db, 'c1')
    expect(p.outcomes()).toEqual({ d1: { outcome: 'not_found', head: 'd1' } })
    const card = journalDomainQueueRow(p.db, target, 'c1')!.card
    expect(card.state).toBe('returned')
    expect(card.body.connectorClaim).toBeUndefined()
    expect(card.body.connectorDelivery).toBeUndefined()
    // A cold restart: recovery reads the same closed request and the same claimless card.
    p.db.close()
    const after = start({ continuationsSettled: Promise.resolve() })
    after.show([after.message('m1'), after.message('c1')], [pausedSubmission('c1')])
    await after.recovery.boot()
    expect(after.outcomes()).toEqual({ d1: { outcome: 'not_found', head: 'd1' } })
    // Its Retry: no claim, so no row is claimed or filled by it, and its running turn is not the
    // conversation's (chatTurnFacts reads only a running opener's claim), so nothing is told.
    admit(after.db, 'retry-1', journalDomainQueueRow(after.db, target, 'c1')!.card.body)
    await after.recovery.boot()
    expect(
      readJournalConnectorReplies(after.db).filter((row) => row.claimMessageId === 'retry-1')
    ).toEqual([])
    expect(after.outcomes()).toEqual({ d1: { outcome: 'not_found', head: 'd1' } })
  })
})
