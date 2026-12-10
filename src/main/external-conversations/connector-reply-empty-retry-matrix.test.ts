import { describe, expect, it, beforeEach } from 'vitest'

import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionTurnReply } from '../../shared/agent-session/requests/structured-agent-session-turn-reply'
import { journalItemHasSideEffects } from '../../shared/agent-session/requests/tool-call-side-effects'
import { codexImageItemBody } from '../codex/structured/items/codex-image-item-translation'

import type { EmptyRetrySend } from './external-conversation-reply-empty-retry'
import {
  ConnectorReplyOutbox,
  type ConnectorReplyEvent
} from '../connector-cloud/connector-reply-outbox'

import { retryAskerOf } from './external-conversation-turn-ends'

import {
  NOW,
  SLACK,
  installReplyMatrix,
  admit,
  asked,
  start,
  stampOf,
  submissionOf
} from './connector-reply-matrix.test-fixture'
import { dispatched, journalFileReads, recorded } from './connector-reply-journal-file.test-fixture'

// The empty-turn retry over the restart matrix's real journal, fill and recovery.

installReplyMatrix()

describe('an empty turn is asked once more, from its live end only', () => {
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
  const asks: AgentJournalMessageItem[] = []
  const send =
    (result: Awaited<ReturnType<EmptyRetrySend>>): EmptyRetrySend =>
    async (_id, body) => {
      asks.push(body)
      return result
    }
  beforeEach(() => asks.splice(0))
  const asking = (result: Awaited<ReturnType<EmptyRetrySend>>) =>
    start({ bot: true, continuationsSettled: Promise.resolve(), retry: { send: send(result) } })
  const stamps = [stampOf('d1')]
  const ended = { sessionId: 'chat-1', stamps, prose: '', bot: true, links: [] }
  const solo = { ...ended, ...retryAskerOf(asked('d1'), stamps) }
  const end = (opener: string, key = 'item:t1', toolsRan = false) => ({
    turnItemId: key,
    openerItemId: agentJournalSubmissionKey(opener),
    outcome: 'success' as const,
    toolsRan,
    turnStartedAt: NOW,
    live: true as const
  })
  const liveEnd = (p: ReturnType<typeof start>, key: string, opener: string, toolsRan: boolean) =>
    p.fillTurn({ ...solo, ...end(opener, key, toolsRan) })

  it('asks once after reads; the retry still empty, its words before a tool included, closes with no answer', async () => {
    const p = asking('accepted')
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1'), tool('item:t1', 40), ...p.turn('item:t1', 'm1', 'completed')])
    await liveEnd(p, 'item:t1', 'm1', false)
    expect(p.outcomes()).toEqual({ d1: { outcome: null } })
    admit(p.db, 'r1', asks[0]!)
    p.show([...p.items(), p.message('r1'), ...p.turn('item:t2', 'r1', 'completed')])
    await p.fillTurn({ ...solo, earlierProse: 'Let me check.', ...end('r1', 'item:t2') })
    await p.publish()
    expect(asks).toHaveLength(1)
    expect(p.outcomes()).toEqual({ d1: { outcome: 'no_answer', head: 'd1' } })
  })

  it('never holds a row an older build admitted: its own quiet rule fills it live', async () => {
    const p = asking('accepted')
    admit(p.db, 'm1', asked('d1'))
    p.db.prepare('UPDATE journal_connector_replies SET quiet_rule=NULL').run()
    p.show([p.message('m1'), ...p.turn('item:t1', 'm1', 'completed')])
    await liveEnd(p, 'item:t1', 'm1', false)
    expect([asks.length, p.outcomes().d1?.outcome]).toEqual([0, 'no_answer'])
  })

  it('never asks after a tool that may have acted; the thread hears so at once', async () => {
    const p = asking('accepted')
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1'), ...p.turn('item:t1', 'm1', 'completed')])
    await liveEnd(p, 'item:t1', 'm1', true)
    expect(asks).toHaveLength(0)
    expect(p.outcomes()).toEqual({ d1: { outcome: 'no_answer', head: 'd1', toolsRan: true } })
  })

  it.each([null, 'Write', 'Read'])(
    'answers with the saved image without retrying (trailing tool: %s)',
    async (trailingTool) => {
      const p = asking('accepted')
      admit(p.db, 'm1', asked('d1'))
      const key = 'item:t1'
      const image: AgentJournalRenderItem = {
        ...tool(key, 40),
        itemId: 'image-1',
        body: codexImageItemBody({
          id: 'image-1',
          type: 'imageGeneration',
          status: 'completed',
          savedPath: '/workspace/generated.png'
        })
      }
      const trailing = trailingTool
        ? [{ ...tool(key, 41), body: { ...call, name: trailingTool } }]
        : []
      const [turn] = p.turn(key, 'm1', 'completed')
      p.show([p.message('m1'), image, ...trailing, { ...turn!, sequence: 42, observedAt: 42 }])
      const { prose, botProse, toolsRan } = structuredAgentSessionTurnReply(p.items(), key)
      await p.fillTurn({
        ...solo,
        ...end('m1', key, toolsRan),
        prose: botProse,
        earlierProse: prose
      })
      expect([asks.length, p.outcomes()]).toEqual([
        0,
        { d1: { outcome: 'answered', prose: 'Generated image', head: 'd1' } }
      ])
    }
  )

  it('requires a completed generated image with a file path', () => {
    const path = '/workspace/image.png'
    const generation = { id: 'image-1', type: 'imageGeneration', status: 'completed' }
    const attachment: AgentJournalMessageItem = {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'image-ref', path }]
    }
    const displayOnly = [
      codexImageItemBody({ id: 'view-1', type: 'imageView', path }),
      codexImageItemBody({ ...generation, status: 'failed', savedPath: path }),
      codexImageItemBody({ ...generation, status: 'in_progress', savedPath: path }),
      codexImageItemBody(generation),
      codexImageItemBody({ ...generation, result: 'cG5n', savedPath: ' ' }),
      attachment,
      { ...attachment, role: 'user' as const },
      {
        ...attachment,
        blocks: [{ type: 'text' as const, text: '::orca-visual{file="chart.html"}' }]
      }
    ]
    const saved = codexImageItemBody({ ...generation, savedPath: path })
    expect([saved, ...displayOnly].map(journalItemHasSideEffects)).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false
    ])
  })

  it('never asks for a turn found at boot; its words before its last tool still answer', async () => {
    const p = asking('accepted')
    admit(p.db, 'm1', asked('d1'))
    const said = p.turn('item:t1', 'm1', 'completed', 'Here it is.')
    p.show([p.message('m1'), ...said.slice(0, 1), tool('item:t1', 60), ...said.slice(1)])
    await p.recovery.boot()
    expect(asks).toHaveLength(0)
    expect(p.outcomes()).toEqual({ d1: { outcome: 'answered', prose: 'Here it is.', head: 'd1' } })
  })

  it('at boot, a chat that posted into its thread keeps its earlier words out of the answer', async () => {
    const p = start({ bot: true, retry: { posted: true, send: send('accepted') } })
    admit(p.db, 'm1', asked('d1'))
    const said = p.turn('item:t1', 'm1', 'completed', 'Here it is.')
    p.show([p.message('m1'), ...said.slice(0, 1), tool('item:t1', 60), ...said.slice(1)])
    await p.recovery.boot()
    expect(asks).toHaveLength(0)
    expect(p.outcomes().d1?.outcome).toBe('no_answer')
  })

  it('never asks when the chat tried a post of its own in the turn', async () => {
    const p = start({ bot: true, retry: { posted: true, send: send('accepted') } })
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1'), ...p.turn('item:t1', 'm1', 'completed')])
    await p.fillTurn({ ...solo, earlierProse: 'Posting it.', ...end('m1') })
    expect(asks).toHaveLength(0)
    expect(p.outcomes()).toEqual({ d1: { outcome: 'no_answer', head: 'd1' } })
  })

  it('keeps the root’s answer when a child’s tool call lands after it', async () => {
    const p = start({ bot: true, continuationsSettled: Promise.resolve() })
    admit(p.db, 'm1', asked('d1'))
    const said = p.turn('item:t1', 'm1', 'completed', 'Here it is.')
    const child = { ...tool('item:t1', 60), agentId: 'sub-1' }
    p.show([p.message('m1'), ...said.slice(0, 1), child, ...said.slice(1)])
    await p.recovery.boot()
    expect(p.outcomes()).toEqual({
      d1: { outcome: 'answered', prose: 'Here it is.', head: 'd1' }
    })
  })

  it('never asks for a turn that answered more than its opener; its earlier words answer', async () => {
    const p = asking('accepted')
    const both = ['d1', 'd2'].map((id, at) => (admit(p.db, `m${at + 1}`, asked(id)), stampOf(id)))
    p.show([p.message('m1'), p.message('m2'), ...p.turn('item:t1', 'm1', 'completed')])
    await p.fillTurn({ ...ended, stamps: both, earlierProse: 'Done.', ...end('m1') })
    expect([asks.length, p.outcomes().d2?.prose]).toEqual([0, 'Done.'])
  })

  it('gives a request steered into a still-empty retry the retry’s one no-answer line', async () => {
    const p = asking('accepted')
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1'), tool('item:t1', 40), ...p.turn('item:t1', 'm1', 'completed')])
    await liveEnd(p, 'item:t1', 'm1', false)
    admit(p.db, 'r1', asks[0]!)
    admit(p.db, 'm2', asked('d2'))
    const said = p.turn('item:t2', 'r1', 'completed', 'Earlier words.')
    p.show(
      [...p.items(), p.message('r1'), p.message('m2'), said[0]!, tool('item:t2', 60), said[1]!],
      [submissionOf('m2', { answeredInTurn: { via: 'steer', turnItemId: 'item:t2' } })]
    )
    await p.recovery.boot()
    const same = { outcome: 'no_answer', head: 'd1' }
    expect(p.outcomes()).toEqual({ d1: same, d2: same })
  })

  // The outbox sending what is owed, each send accepted (its rows sent, then gone).
  const outboxOf = (p: ReturnType<typeof start>) => {
    const events: ConnectorReplyEvent[] = []
    const outbox = new ConnectorReplyOutbox('account-a', () => p.journal, {
      owed: () => {},
      wake: () => {},
      route: () => ({
        outbox: true,
        client: {
          hostName: () => 'laptop',
          push: (pushed) => events.push(...pushed),
          post: async () => ({ ok: true, value: {} })
        }
      })
    })
    return {
      sendOwed: async () => {
        const from = events.length
        await outbox.drain()
        await outbox.accepted(events.slice(from))
      },
      sent: () => {
        outbox.retire()
        return events.map(({ deliveryIds, answerDeliveryId, outcome, prose }) => ({
          deliveryIds,
          answerDeliveryId,
          outcome,
          prose
        }))
      }
    }
  }

  it('keeps the retry’s one no-answer line for a request steered in, proved only after the first was sent', async () => {
    const p = asking('accepted')
    const { sendOwed, sent } = outboxOf(p)
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1'), tool('item:t1', 40), ...p.turn('item:t1', 'm1', 'completed')])
    await liveEnd(p, 'item:t1', 'm1', false)
    admit(p.db, 'r1', asks[0]!)
    admit(p.db, 'm2', asked('d2'))
    const said = p.turn('item:t2', 'r1', 'completed', 'Earlier words.')
    const items = [...p.items(), p.message('r1'), p.message('m2'), said[0]!, tool('item:t2', 60)]
    // The retry's live end knows only its claim; the steer into it is proved later.
    p.show([...items, said[1]!])
    await p.fillTurn({ ...solo, earlierProse: 'Earlier words.', ...end('r1', 'item:t2') })
    await sendOwed()
    expect(p.outcomes()).toEqual({ d2: { outcome: null } })
    p.show(
      [...items, said[1]!],
      [submissionOf('m2', { answeredInTurn: { via: 'steer', turnItemId: 'item:t2' } })]
    )
    await p.recovery.boot()
    await sendOwed()
    expect(sent()).toEqual([
      { deliveryIds: ['d1'], answerDeliveryId: 'd1', outcome: 'no_answer', prose: undefined },
      { deliveryIds: ['d1', 'd2'], answerDeliveryId: 'd1', outcome: 'no_answer', prose: undefined }
    ])
    expect(p.outcomes()).toEqual({})
  })

  it('gives another conversation steered into a retry’s chained continuation its own earlier words', async () => {
    const p = asking('accepted')
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1'), tool('item:t1', 40), ...p.turn('item:t1', 'm1', 'completed')])
    await liveEnd(p, 'item:t1', 'm1', false)
    admit(p.db, 'r1', asks[0]!)
    const elsewhere = { ...SLACK, externalId: 'slack:T1:C2:9.9' }
    const d2 = asked('d2')
    admit(p.db, 'm2', {
      ...d2,
      connectorDelivery: { ...d2.connectorDelivery!, conversation: elsewhere }
    })
    p.show(
      [...p.items(), p.message('r1'), p.message('m2'), ...p.turn('item:t2', 'r1', 'interrupted')],
      [submissionOf('m2', { answeredInTurn: { via: 'steer', turnItemId: 'item:t2' } })]
    )
    const chained = await p.recovery.claimFor('chat-1', {
      turnId: 'provider-item:t2',
      kind: 'restart'
    })
    expect(chained?.emptyRetried?.map((stamp) => stamp.deliveryId)).toEqual(['d1'])
    admit(p.db, 'c1', { kind: 'message', role: 'user', blocks: [], connectorClaim: chained! })
    const said = p.turn('item:t3', 'c1', 'completed', 'Earlier words.')
    p.show([...p.items(), p.message('c1'), said[0]!, tool('item:t3', 90), said[1]!])
    await p.recovery.boot()
    expect(p.outcomes()).toEqual({
      d1: { outcome: 'no_answer', head: 'd1' },
      d2: { outcome: 'answered', prose: 'Earlier words.', head: 'd2' }
    })
  })

  // In the journal file: a retry whose turn ended with words before a tool, its row sent and gone
  // before a request steered into it is proved. What the outbox sent.
  const lateSteer = async (retryAsk: (ask: AgentJournalMessageItem) => AgentJournalMessageItem) => {
    const p = start({
      bot: true,
      continuationsSettled: Promise.resolve(),
      retry: { send: send('accepted') },
      journalReads: journalFileReads
    })
    const { sendOwed, sent } = outboxOf(p)
    const row = (turn: string, ordinal: number) =>
      ({ provider: 'codex', threadId: 'thread', turnId: turn, ordinal }) as const
    const opened = (turn: string, opener: string, state: 'running' | 'completed') =>
      recorded(p.db, row(turn, 0), {
        kind: 'turn',
        turnId: `provider-${turn}`,
        state,
        ...(state === 'completed' ? { outcome: 'success' as const } : {}),
        startedAt: NOW,
        userItemId: agentJournalSubmissionKey(opener)
      })
    const accepted = (id: string, turn: string) =>
      dispatched(p.db, {
        clientMessageId: id,
        fence: 1,
        state: 'accepted',
        providerIdentity: row(turn, 9)
      })
    admit(p.db, 'm1', asked('d1'))
    accepted('m1', 't1')
    const t1 = opened('t1', 'm1', 'running')
    recorded(p.db, row('t1', 1), call, t1)
    opened('t1', 'm1', 'completed')
    await liveEnd(p, t1, 'm1', false)
    admit(p.db, 'r1', retryAsk(asks[0]!))
    accepted('r1', 't2')
    const t2 = opened('t2', 'r1', 'running')
    admit(p.db, 'm2', asked('d2'))
    const words = { kind: 'message', role: 'assistant' } as const
    recorded(
      p.db,
      row('t2', 1),
      { ...words, blocks: [{ type: 'text', text: 'Earlier words.' }] },
      t2
    )
    recorded(p.db, row('t2', 2), call, t2)
    opened('t2', 'r1', 'completed')
    // The retry's live end knows only its claim: d1 is sent and gone before the steer is proved.
    await p.fillTurn({ ...solo, earlierProse: 'Earlier words.', ...end('r1', t2) })
    await sendOwed()
    expect(p.outcomes()).toEqual({ d2: { outcome: null } })
    dispatched(p.db, {
      clientMessageId: 'm2',
      fence: 1,
      state: 'accepted',
      providerIdentity: row('t2', 8),
      answeredInTurn: { turn: row('t2', 0), via: 'steer' }
    })
    await p.recovery.boot()
    await sendOwed()
    return sent()
  }

  it('in the journal file, keeps the retry’s no-answer line for a steer proved after the first was sent', async () => {
    expect(await lateSteer((ask) => ask)).toEqual([
      { deliveryIds: ['d1'], answerDeliveryId: 'd1', outcome: 'no_answer', prose: undefined },
      { deliveryIds: ['d1', 'd2'], answerDeliveryId: 'd1', outcome: 'no_answer', prose: undefined }
    ])
  })

  it('gives a steer into an older build’s retry, its row already sent, the retry’s earlier words', async () => {
    // That build's retry names none it retried: the bounded upgrade window emptyRetryOf states.
    const older = (ask: AgentJournalMessageItem): AgentJournalMessageItem => {
      const { cutTurnId, cutKind, origin } = ask.connectorClaim!
      return { ...ask, connectorClaim: { cutTurnId, cutKind, origin } }
    }
    expect(await lateSteer(older)).toEqual([
      { deliveryIds: ['d1'], answerDeliveryId: 'd1', outcome: 'no_answer', prose: undefined },
      {
        deliveryIds: ['d1', 'd2'],
        answerDeliveryId: 'd1',
        outcome: 'answered',
        prose: 'Earlier words.'
      }
    ])
  })

  it('uses a new conversation head’s rule for fallback prose even with a legacy carried row', async () => {
    const p = start({ bot: true, continuationsSettled: Promise.resolve() })
    admit(p.db, 'm1', asked('d1', ['d2']))
    p.db
      .prepare("UPDATE journal_connector_replies SET quiet_rule=NULL WHERE delivery_id='d2'")
      .run()
    const stamps = [{ ...stampOf('d1'), carried: ['d2'] }]
    await p.fillTurn({ ...ended, stamps, earlierProse: 'Done. NO_REPLY', ...end('m1') })
    const answer = { outcome: 'answered', prose: 'Done.', head: 'd1' }
    expect(p.outcomes()).toEqual({ d1: answer, d2: answer })
  })

  it('closes under one answer when the ask is refused, with words from before its tool', async () => {
    const p = asking('refused')
    admit(p.db, 'm1', asked('d1', ['d2']))
    const said = p.turn('item:t1', 'm1', 'completed', 'Here it is.')
    p.show([p.message('m1'), ...said.slice(0, 1), tool('item:t1', 60), ...said.slice(1)])
    await p.fillTurn({ ...solo, stamps: [{ ...stampOf('d1'), carried: ['d2'] }], ...end('m1') })
    await p.publish()
    const closed = { outcome: 'answered', prose: 'Here it is.', head: 'd1' }
    expect([asks.length, p.outcomes()]).toEqual([1, { d1: closed, d2: closed }])
  })

  it('stays quiet when the ask is refused and its words before its tool were the quiet marker', async () => {
    const p = asking('refused')
    admit(p.db, 'm1', asked('d1', ['d2']))
    const said = p.turn('item:t1', 'm1', 'completed', 'NO_REPLY')
    p.show([p.message('m1'), ...said.slice(0, 1), tool('item:t1', 60), ...said.slice(1)])
    await p.fillTurn({ ...solo, stamps: [{ ...stampOf('d1'), carried: ['d2'] }], ...end('m1') })
    await p.publish()
    expect([asks.length, p.outcomes()]).toEqual([
      1,
      { d1: { outcome: 'quiet', head: 'd1' }, d2: { outcome: 'quiet', head: 'd2' } }
    ])
  })
})
