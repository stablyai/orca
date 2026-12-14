import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { FakeWeixinServer } from './__tests__/fake-weixin-server'
import { weixinDeliveryId } from './weixin-addressing'
import { WeixinProtocolClient } from './weixin-protocol-client'
import {
  WeixinReplyDrain,
  weixinReplyAccount,
  WEIXIN_REPLY_CONTEXT_TTL_MS
} from './weixin-reply-drain'
import { WeixinStateStore } from './weixin-state-store'

const NOW = 1_700_000_000_000
const EXTERNAL_ID = 'weixin:ilink-1:wxid_owner'
const DELIVERY_A = weixinDeliveryId('ilink-1', 'm:1')
const DELIVERY_B = weixinDeliveryId('ilink-1', 'm:2')

function row(
  prose: string,
  patch: Partial<JournalConnectorReplyRow> = {}
): JournalConnectorReplyRow {
  return {
    account: weixinReplyAccount('ilink-1'),
    deliveryId: DELIVERY_A,
    conversation: { source: 'weixin', externalId: EXTERNAL_ID },
    sessionId: 's-1',
    epoch: 'e-1',
    messageId: 'm-1',
    queued: false,
    fill: {
      answerDeliveryId: DELIVERY_A,
      outcome: 'answered',
      prose,
      filledAt: NOW
    },
    ...patch
  }
}

type Binding = { messageKey: string; userId: string; contextToken: string; boundAt: number }

describe('WeixinReplyDrain', () => {
  const dirs: string[] = []
  const servers: FakeWeixinServer[] = []

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function harness(bindings: Binding[], rows: JournalConnectorReplyRow[] = []) {
    const fake = new FakeWeixinServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    const dir = mkdtempSync(join(tmpdir(), 'weixin-drain-'))
    dirs.push(dir)
    const store = new WeixinStateStore(join(dir, 'state.json'), { persistDebounceMs: 0 })
    await store.load()
    for (const binding of bindings) {
      await store.bindReply('ilink-1', {
        externalId: EXTERNAL_ID,
        messageKey: binding.messageKey,
        userId: binding.userId,
        contextToken: binding.contextToken,
        boundAt: binding.boundAt,
        messageId: Number(binding.messageKey.slice(2)) || 0
      })
    }
    const owed: JournalConnectorReplyRow[] = rows.length > 0 ? rows : [row('Here is the answer')]
    const acked: string[] = []
    const problems: string[] = []
    let delivered = 0
    const journal: ConnectorReplyJournal = {
      read: async () => [],
      fillOutcomes: async () => false,
      readOwed: async () => [...owed],
      sent: async (keys) => {
        for (const key of keys) {
          acked.push(key.deliveryId)
          const index = owed.findIndex((entry) => entry.deliveryId === key.deliveryId)
          if (index !== -1) {
            owed.splice(index, 1)
          }
        }
      }
    }
    const client = new WeixinProtocolClient({
      baseUrl,
      token: 'fake-token',
      allowLoopbackBase: true
    })
    const drain = new WeixinReplyDrain({
      journal,
      ilinkBotId: 'ilink-1',
      client,
      stateStore: store,
      getBot: () => null,
      onProblem: (problem) => problems.push(problem),
      onDelivered: () => {
        delivered += 1
      },
      now: () => NOW
    })
    return { drain, fake, store, acked, problems, owed, delivered: () => delivered }
  }

  it('posts the answer into the conversation whose context token it holds', async () => {
    const h = await harness([
      { messageKey: 'm:1', userId: 'wxid_owner', contextToken: 'ctx-1', boundAt: NOW - 1_000 }
    ])
    expect(await h.drain.drain()).toBe(true)
    const [sent] = h.fake.sentMessages()
    expect(sent).toMatchObject({
      toUserId: 'wxid_owner',
      text: 'Here is the answer',
      contextToken: 'ctx-1'
    })
    expect(sent?.clientId).toMatch(/^orca-/)
    expect(h.acked).toEqual([DELIVERY_A])
    expect(h.delivered()).toBe(1)
  })

  it("answers A with A's own context after B has arrived, in either order", async () => {
    const h = await harness(
      [
        { messageKey: 'm:1', userId: 'wxid_owner', contextToken: 'ctx-A', boundAt: NOW - 2_000 },
        { messageKey: 'm:2', userId: 'wxid_owner', contextToken: 'ctx-B', boundAt: NOW - 1_000 }
      ],
      // B finished first: its own row is posted first, then A's late answer.
      [
        row('Answer to B', {
          deliveryId: DELIVERY_B,
          fill: {
            answerDeliveryId: DELIVERY_B,
            outcome: 'answered',
            prose: 'Answer to B',
            filledAt: NOW
          }
        }),
        row('Answer to A', {
          fill: {
            answerDeliveryId: DELIVERY_A,
            outcome: 'answered',
            prose: 'Answer to A',
            filledAt: NOW
          }
        })
      ]
    )
    expect(await h.drain.drain()).toBe(true)
    expect(h.fake.sentMessages().map((m) => [m.text, m.contextToken])).toEqual([
      ['Answer to B', 'ctx-B'],
      ['Answer to A', 'ctx-A']
    ])
  })

  it("answers a merged batch with the batch's first message context, not the newest", async () => {
    const h = await harness(
      [
        { messageKey: 'm:1', userId: 'wxid_owner', contextToken: 'ctx-A', boundAt: NOW - 2_000 },
        { messageKey: 'm:2', userId: 'wxid_owner', contextToken: 'ctx-B', boundAt: NOW - 1_000 }
      ],
      [
        // Two queued messages, one answer: the fill names the batch's earliest delivery (A).
        row('One answer', {
          deliveryId: DELIVERY_A,
          fill: {
            answerDeliveryId: DELIVERY_A,
            outcome: 'answered',
            prose: 'One answer',
            filledAt: NOW
          }
        }),
        row('One answer', {
          deliveryId: DELIVERY_B,
          fill: {
            answerDeliveryId: DELIVERY_A,
            outcome: 'answered',
            prose: 'One answer',
            filledAt: NOW
          }
        })
      ]
    )
    expect(await h.drain.drain()).toBe(true)
    expect(h.fake.sentMessages()).toHaveLength(1)
    expect(h.fake.sentMessages()[0]?.contextToken).toBe('ctx-A')
    expect(h.acked.sort()).toEqual([DELIVERY_A, DELIVERY_B].sort())
  })

  it("stops a message whose context is gone instead of borrowing the conversation's newer one", async () => {
    const h = await harness(
      // Only B's context is known; A's answer must not go out on B's token.
      [{ messageKey: 'm:2', userId: 'wxid_owner', contextToken: 'ctx-B', boundAt: NOW - 1_000 }],
      [row('Answer to A')]
    )
    expect(await h.drain.drain()).toBe(true)
    expect(h.fake.sentMessages()).toEqual([])
    expect(h.problems).toEqual(['reply_context_missing'])
    expect(h.acked).toEqual([DELIVERY_A])
    expect(h.store.getReplyBinding('ilink-1', 'm:2')?.contextToken).toBe('ctx-B')
  })

  it('stops without sending when the conversation has no bound context', async () => {
    const h = await harness([])
    expect(await h.drain.drain()).toBe(true)
    expect(h.fake.sentMessages()).toEqual([])
    expect(h.problems).toEqual(['reply_context_missing'])
    expect(h.acked).toEqual([DELIVERY_A])
    expect(h.delivered()).toBe(0)
  })

  it('retires a context older than a day instead of guessing', async () => {
    const h = await harness([
      {
        messageKey: 'm:1',
        userId: 'wxid_owner',
        contextToken: 'ctx-old',
        boundAt: NOW - WEIXIN_REPLY_CONTEXT_TTL_MS - 1
      }
    ])
    expect(await h.drain.drain()).toBe(true)
    expect(h.fake.sentMessages()).toEqual([])
    expect(h.problems).toEqual(['reply_context_stale'])
    expect(h.store.getReplyBinding('ilink-1', 'm:1')).toBeNull()
  })

  it('never borrows another conversation: a rebound account user is refused', async () => {
    const h = await harness([
      {
        messageKey: 'm:1',
        userId: 'wxid_someone_else',
        contextToken: 'ctx-other',
        boundAt: NOW - 1_000
      }
    ])
    expect(await h.drain.drain()).toBe(true)
    expect(h.fake.sentMessages()).toEqual([])
    expect(h.problems).toEqual(['reply_context_missing'])
  })

  it('retires a refused token and keeps the network case owed for a retry', async () => {
    const first = await harness([
      { messageKey: 'm:1', userId: 'wxid_owner', contextToken: 'ctx-1', boundAt: NOW - 1_000 }
    ])
    first.fake.failNext('sendmessage', { kind: 'json', ret: 40001, errmsg: 'context expired' })
    expect(await first.drain.drain()).toBe(true)
    expect(first.problems).toEqual(['reply_context_stale'])
    expect(first.acked).toEqual([DELIVERY_A])
    expect(first.store.getReplyBinding('ilink-1', 'm:1')).toBeNull()

    const second = await harness([
      { messageKey: 'm:1', userId: 'wxid_owner', contextToken: 'ctx-1', boundAt: NOW - 1_000 }
    ])
    second.fake.failNext('sendmessage', { kind: 'http', status: 503 })
    expect(await second.drain.drain()).toBe(false)
    expect(second.acked).toEqual([])
    expect(second.owed).toHaveLength(1)
    expect(second.delivered()).toBe(0)
  })

  it('reports a delivery that is not one of its messages as missing, never as another message', async () => {
    const h = await harness(
      [{ messageKey: 'm:2', userId: 'wxid_owner', contextToken: 'ctx-B', boundAt: NOW - 1_000 }],
      [
        row('Typed in Orca', {
          deliveryId: 'typed-in-orca-1',
          fill: {
            answerDeliveryId: 'typed-in-orca-1',
            outcome: 'answered',
            prose: 'Typed in Orca',
            filledAt: NOW
          }
        })
      ]
    )
    expect(await h.drain.drain()).toBe(true)
    expect(h.fake.sentMessages()).toEqual([])
    expect(h.problems).toEqual(['reply_context_missing'])
  })
})
