import { describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { JournalSqlScope } from '../native-chat/agent-session-journal/chat-reads/journal-sql-scope'
import { recordJournalConnectorReplies } from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import { applyJournalDomainDispatch } from '../native-chat/agent-session-journal/dispatch/journal-domain-dispatch'
import {
  readJournalDomainOperationWindow,
  type JournalOperationWindowAnchors
} from '../native-chat/agent-session-journal/operation-window/journal-domain-operation-window'
import { conversationReplyFill } from './external-conversation-reply-fill'

import {
  NOW,
  installReplyMatrix,
  admit,
  asked,
  stampOf,
  start,
  submissionOf,
  target
} from './connector-reply-matrix.test-fixture'

// Restart matrix, desktop side: a real journal file reopened on every "restart", the real
// admission writer, recovery and fill, a fake clock. Each case asserts the rows' durable outcome.

installReplyMatrix()

describe('a restart cut, continued at launch', () => {
  it('answers the cut request and its carried send under the original head with the continuation’s words', async () => {
    const launch = Promise.withResolvers<void>()
    const before = start()
    admit(before.db, 'm1', asked('d1', ['d2']))
    before.db.close()
    // Restart: the turn m1 opened was cut; this launch continues it.
    const p = start({ continuationsSettled: launch.promise })
    p.show([p.message('m1'), ...p.turn('item:t1', 'm1', 'interrupted')])
    await p.recovery.boot()
    expect(p.outcomes()).toEqual({ d1: { outcome: null }, d2: { outcome: null } })
    const claim = await p.recovery.claimFor('chat-1', {
      turnId: 'provider-item:t1',
      kind: 'restart'
    })
    expect(claim?.origin.map((stamp) => stamp.deliveryId)).toEqual(['d1', 'd2'])
    admit(p.db, 'c1', {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Continue.' }],
      connectorClaim: claim!
    })
    p.show([...p.items(), p.message('c1'), ...p.turn('item:t2', 'c1', 'completed', 'All fixed.')])
    launch.resolve()
    await p.publish()
    expect(p.outcomes()).toEqual({
      d1: { outcome: 'answered', prose: 'All fixed.', head: 'd1' },
      d2: { outcome: 'answered', prose: 'All fixed.', head: 'd1' }
    })
  })

  it('never lets the cut turn’s own late end fill a row its continuation claimed', async () => {
    const p = start({ continuationsSettled: Promise.resolve() })
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1'), ...p.turn('item:t1', 'm1', 'interrupted')])
    const claim = await p.recovery.claimFor('chat-1', {
      turnId: 'provider-item:t1',
      kind: 'restart'
    })
    admit(p.db, 'c1', {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Continue.' }],
      connectorClaim: claim!
    })
    const fill = conversationReplyFill(
      () => p.journal,
      () => {}
    )
    await fill({
      sessionId: 'chat-1',
      turnItemId: 'item:t1',
      stamps: claim!.origin,
      openerItemId: agentJournalSubmissionKey('m1'),
      outcome: 'success',
      prose: 'Stale words.',
      bot: false,
      links: []
    })
    expect(p.outcomes()).toEqual({ d1: { outcome: null } })
  })

  it('answers through a second continuation when a restart cut the first before its turn opened', async () => {
    const p = start({ continuationsSettled: Promise.resolve() })
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1'), ...p.turn('item:t1', 'm1', 'interrupted')])
    const first = await p.recovery.claimFor('chat-1', {
      turnId: 'provider-item:t1',
      kind: 'restart'
    })
    admit(p.db, 'c1', {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Continue.' }],
      connectorClaim: first!
    })
    // The next launch's marker names the continuation's own send: no turn took it.
    p.show([...p.items(), p.message('c1')], [submissionOf('c1', { dispatchState: 'pending' })])
    const second = await p.recovery.claimFor('chat-1', { turnId: 'c1', kind: 'restart' })
    expect(second?.origin.map((stamp) => stamp.deliveryId)).toEqual(['d1'])
    admit(p.db, 'c2', {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Continue.' }],
      connectorClaim: second!
    })
    p.show([...p.items(), p.message('c2'), ...p.turn('item:t2', 'c2', 'completed', 'Picked up.')])
    await p.recovery.boot()
    expect(p.outcomes()).toEqual({ d1: { outcome: 'answered', prose: 'Picked up.', head: 'd1' } })
  })

  it('answers each person once when a second one joins the continuation before it is cut too', async () => {
    const p = start({ continuationsSettled: Promise.resolve() })
    const next = async (messageId: string, turnId: string) => {
      const connectorClaim = await p.recovery.claimFor('chat-1', { turnId, kind: 'restart' })
      admit(p.db, messageId, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Continue.' }],
        connectorClaim: connectorClaim!
      })
      return connectorClaim!.origin.map((stamp) => stamp.deliveryId)
    }
    const inChannel = (id: string, channel: string) => ({
      ...asked(id),
      connectorDelivery: {
        ...stampOf(id),
        conversation: { source: 'slack', externalId: `slack:T1:${channel}:3.4` }
      }
    })
    admit(p.db, 'm1', asked('d1'))
    admit(p.db, 'm2', inChannel('d2', 'C2'))
    admit(p.db, 'm3', inChannel('d3', 'C3'))
    // The cut send no turn took, a message still waiting for its own turn, and one no turn shows it took.
    p.show(
      [p.message('m1'), p.message('m2'), p.message('m3')],
      [
        submissionOf('m1', { dispatchState: 'unknown' }),
        submissionOf('m2', { dispatchState: 'pending' }),
        submissionOf('m3', { dispatchState: 'unknown', recovered: true })
      ]
    )
    expect(await next('c1', 'm1')).toEqual(['d1'])
    // The agent takes it into the continuation's turn, which is cut as well.
    p.show(
      [...p.items(), p.message('c1'), ...p.turn('item:t1', 'c1', 'interrupted')],
      [submissionOf('m2', { answeredInTurn: { turnItemId: 'item:t1', via: 'steer' } })]
    )
    expect(await next('c2', 'provider-item:t1')).toEqual(['d1', 'd2'])
    p.show([...p.items(), p.message('c2'), ...p.turn('item:t2', 'c2', 'completed', 'All fixed.')])
    await p.recovery.boot()
    expect(p.outcomes()).toEqual({
      d1: { outcome: 'answered', prose: 'All fixed.', head: 'd1' },
      d2: { outcome: 'answered', prose: 'All fixed.', head: 'd2' },
      d3: { outcome: 'interrupted', category: 'unconfirmed', head: 'd3' }
    })
  })

  it('tells a sender the continuation does not name when it is refused, never the one it may still name', async () => {
    const lost = { dispatchState: 'unknown', recovered: true } as const
    const p = start({ continuationsSettled: Promise.resolve() })
    admit(p.db, 'm1', asked('d1', ['d1b']))
    p.show([p.message('m1')], [submissionOf('m1', lost)])
    await p.recovery.boot()
    expect(p.outcomes()).toEqual({ d1: { outcome: null }, d1b: { outcome: null } })
    admit(p.db, 'm2', asked('d2'))
    p.show([...p.items(), p.message('m2')], [submissionOf('m1', lost), submissionOf('m2', lost)])
    const connectorClaim = await p.recovery.claimFor('chat-1', { turnId: 'm2', kind: 'restart' })
    admit(p.db, 'c1', {
      kind: 'message',
      role: 'user',
      origin: 'restart-continuation',
      blocks: [{ type: 'text', text: 'Continue.' }],
      connectorClaim: connectorClaim!
    })
    const sent = [submissionOf('m1', lost), submissionOf('m2', lost)]
    p.show(
      [...p.items(), p.message('c1')],
      [...sent, submissionOf('c1', { dispatchState: 'pending' })]
    )
    await p.publish()
    expect(p.outcomes()).toMatchObject({ d1: { outcome: null }, d2: { outcome: null } })
    p.show(p.items(), [...sent, submissionOf('c1', { dispatchState: 'rejected' })])
    await p.publish()
    expect(p.outcomes()).toMatchObject({
      d1: { outcome: 'interrupted', category: 'unconfirmed', head: 'd1' },
      d1b: { outcome: 'interrupted', category: 'unconfirmed', head: 'd1' },
      d2: { outcome: 'failed' }
    })
  })
})

describe('a claimed reply whose own request is not in this journal', () => {
  const claimed = () => {
    const p = start({ continuationsSettled: Promise.resolve() })
    const earlier = { sessionId: target.sessionId, epoch: 'earlier' }
    recordJournalConnectorReplies(p.db, earlier, 'm1', false, asked('d1'))
    admit(p.db, 'c1', {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Continue.' }],
      connectorClaim: { cutTurnId: 't1', cutKind: 'restart', origin: [stampOf('d1')] }
    })
    return p
  }

  it('takes the words of the continuation that claimed it', async () => {
    const p = claimed()
    p.show([p.message('c1'), ...p.turn('item:t2', 'c1', 'completed', 'All fixed.')])
    await p.recovery.boot()
    expect(p.outcomes()).toMatchObject({ d1: { outcome: 'answered', prose: 'All fixed.' } })
  })

  it('fails when that continuation was refused', async () => {
    const p = claimed()
    p.db.exec('BEGIN IMMEDIATE')
    applyJournalDomainDispatch(
      p.db,
      target,
      {
        kind: 'dispatch',
        input: {
          clientMessageId: 'c1',
          fence: 1,
          state: 'rejected',
          ...agentSessionFailureWords({ kind: 'writeFailed' }, { surface: 'rejection' })
        }
      },
      NOW
    )
    p.db.exec('COMMIT')
    // The real window, so the ids it is asked for decide what recovery sees.
    const operationWindow = async (anchors: JournalOperationWindowAnchors) =>
      readJournalDomainOperationWindow(
        new JournalSqlScope(p.db, target.sessionId, target.epoch),
        anchors
      )
    const reads = await p.chat.journalReads()
    p.chat.journalReads = async () => ({ ...reads, operationWindow })
    await p.recovery.boot()
    expect(p.outcomes()).toMatchObject({ d1: { outcome: 'failed' } })
  })
})

describe('no positional "answered together" across a restart', () => {
  const unrelated: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'unrelated' }]
  }

  it('tells an unconfirmed end for a send an earlier process accepted that no turn proves it took', async () => {
    vi.setSystemTime(NOW)
    const before = start()
    admit(before.db, 'm1', asked('d1'))
    before.db.close()
    vi.setSystemTime(NOW + 60_000)
    const p = start({ continuationsSettled: Promise.resolve() })
    admit(p.db, 'other', unrelated)
    p.show(
      [p.message('m1'), ...p.turn('item:t1', 'other', 'completed', 'Unrelated answer.')],
      [submissionOf('m1', { submittedAt: NOW })]
    )
    await p.recovery.boot()
    expect(p.outcomes()).toEqual({
      d1: { outcome: 'interrupted', head: 'd1', category: 'unconfirmed' }
    })
  })
})

describe('a question a bot asked without waiting, before a tool', () => {
  const question = 'Which color should I use?'

  it('is answered once: not again after a restart, nor with the next turn', async () => {
    const first = start({ bot: true, continuationsSettled: Promise.resolve() })
    admit(first.db, 'm1', asked('d1'))
    const [said, turn] = first.turn('item:t1', 'm1', 'completed', 'NO_REPLY')
    const row = (itemId: string, sequence: number, body: AgentJournalItemBody) => ({
      ...said!,
      itemId,
      sequence,
      body
    })
    const at = said!.sequence
    const chat = [
      first.message('m1'),
      row('ask', at, {
        kind: 'message',
        role: 'assistant',
        blocks: [
          { type: 'text', text: question },
          {
            type: 'tool-call',
            name: 'request_user_input_async',
            callId: 'ask',
            input: { questions: [{ title: question }] }
          }
        ]
      }),
      row('read', at + 1, { kind: 'tool-call', name: 'Read', input: {}, state: 'completed' }),
      { ...said!, sequence: at + 2 },
      { ...turn!, sequence: at + 3 }
    ]
    first.show(chat)
    await first.recovery.boot()
    await first.publish()
    const d1 = { outcome: 'answered', prose: question, head: 'd1' }
    expect(first.outcomes()).toEqual({ d1 })
    first.db.close()

    const next = start({ bot: true, continuationsSettled: Promise.resolve() })
    admit(next.db, 'm2', asked('d2'))
    next.show([...chat, { ...next.message('m2'), sequence: at + 4 }])
    next.show([...next.items(), ...next.turn('item:t2', 'm2', 'completed', 'Used blue.')])
    await next.recovery.boot()
    await next.publish()
    expect(next.outcomes()).toEqual({
      d1,
      d2: { outcome: 'answered', prose: 'Used blue.', head: 'd2' }
    })
  })
})

it.each([true, false, 'ended'])(
  'keeps a refused unwritten Continue for the next account (recovery first %s)',
  async (recover) => {
    let disposition = 'pending'
    const p = start({ usageLimitDisposition: async () => disposition })
    admit(p.db, 'm1', asked('d1'))
    const cut = { turnId: 'item:t1', kind: 'usage_limit' as const }
    p.show([p.message('m1'), ...p.turn(cut.turnId, 'm1', 'failed')])
    await p.limited(cut.turnId, 'm1', [stampOf('d1')])
    const first = await p.recovery.claimFor('chat-1', cut)
    const body = {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: 'Continue.' }]
    }
    admit(p.db, 'c1', { ...body, connectorClaim: first! })
    const refused = submissionOf('c1', {
      rejection: { kind: 'notSignedIn' },
      origin: 'host',
      dispatchState: 'rejected',
      handoverRecorded: true
    })
    p.show([...p.items(), p.message('c1')], [refused])
    if (recover) {
      await p.recovery.boot()
    }
    expect(p.outcomes()).toEqual({ d1: { outcome: null } })
    if (recover === 'ended') {
      disposition = 'ended'
      await p.publish()
      expect(p.outcomes()).toEqual({
        d1: { outcome: 'failed', head: 'd1', category: 'signed_out' }
      })
      return
    }
    const next = await p.recovery.claimFor('chat-1', cut)
    expect(next?.origin.map((s) => s.deliveryId)).toEqual(['d1'])
    admit(p.db, 'c2', { ...body, connectorClaim: next! })
    p.show(
      [...p.items(), p.message('c2'), ...p.turn('item:t2', 'c2', 'completed', 'Done.')],
      [refused]
    )
    await (recover ? p.publish() : p.recovery.boot())
    expect(p.outcomes()).toEqual({ d1: { outcome: 'answered', prose: 'Done.', head: 'd1' } })
  }
)
