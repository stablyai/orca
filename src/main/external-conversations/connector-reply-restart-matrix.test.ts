import { describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { conversationReplyFill } from './external-conversation-reply-fill'

import {
  NOW,
  installReplyMatrix,
  admit,
  asked,
  stampOf,
  start,
  submissionOf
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

describe('usage-limit pause cleared on terminal unwatch', () => {
  it('clears paused state once the unfilled row is filled and drained in the same lifetime', async () => {
    let disposition: 'pending' | 'none' = 'pending'
    const p = start({
      continuationsSettled: Promise.resolve(),
      usageLimitDisposition: async () => disposition
    })
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1'), ...p.turn('item:t1', 'm1', 'failed')])
    await p.limited('item:t1', 'm1', [stampOf('d1')])
    await p.recovery.boot()
    expect(p.recovery.hasPending('chat-1')).toBe(true)

    // Continuation claims the usage-limit cut, live fill resolves it, and journal publication unwatches.
    const claim = await p.recovery.claimFor('chat-1', {
      turnId: 'item:t1',
      kind: 'usage_limit'
    })
    expect(claim?.origin.map((stamp) => stamp.deliveryId)).toEqual(['d1'])
    admit(p.db, 'c1', {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Continue.' }],
      connectorClaim: claim!
    })
    disposition = 'none'
    await p.fillTurn({
      sessionId: 'chat-1',
      turnItemId: 'item:t2',
      stamps: claim!.origin,
      openerItemId: agentJournalSubmissionKey('c1'),
      outcome: 'success',
      prose: 'Recovered after pause.',
      bot: false,
      links: []
    })
    await p.publish()
    expect(p.outcomes()).toEqual({
      d1: { outcome: 'answered', prose: 'Recovered after pause.', head: 'd1' }
    })
    expect(p.recovery.hasPending('chat-1')).toBe(false)
  })
})
