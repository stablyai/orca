import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { FakeWeixinServer } from './__tests__/fake-weixin-server'
import { WeixinProtocolClient } from './weixin-protocol-client'
import {
  WeixinReplyDrain,
  weixinReplyAccount,
  WEIXIN_REPLY_CONTEXT_TTL_MS
} from './weixin-reply-drain'
import { WeixinStateStore } from './weixin-state-store'

const NOW = 1_700_000_000_000
const EXTERNAL_ID = 'weixin:ilink-1:wxid_owner'

function row(
  prose: string,
  patch: Partial<JournalConnectorReplyRow> = {}
): JournalConnectorReplyRow {
  return {
    account: weixinReplyAccount('ilink-1'),
    deliveryId: 'd-1',
    conversation: { source: 'weixin', externalId: EXTERNAL_ID },
    sessionId: 's-1',
    epoch: 'e-1',
    messageId: 'm-1',
    queued: false,
    fill: {
      answerDeliveryId: 'ans-1',
      outcome: 'answered',
      prose,
      filledAt: NOW
    },
    ...patch
  }
}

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

  async function harness(
    binding: { userId: string; contextToken: string; boundAt: number } | null
  ) {
    const fake = new FakeWeixinServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    const dir = mkdtempSync(join(tmpdir(), 'weixin-drain-'))
    dirs.push(dir)
    const store = new WeixinStateStore(join(dir, 'state.json'), { persistDebounceMs: 0 })
    await store.load()
    if (binding) {
      await store.bindReply('ilink-1', {
        externalId: EXTERNAL_ID,
        userId: binding.userId,
        contextToken: binding.contextToken,
        boundAt: binding.boundAt,
        messageId: 1
      })
    }
    const owed: JournalConnectorReplyRow[] = [row('Here is the answer')]
    const acked: string[] = []
    const problems: string[] = []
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
      now: () => NOW
    })
    return { drain, fake, store, acked, problems, owed }
  }

  it('posts the answer into the conversation whose context token it holds', async () => {
    const { drain, fake, acked, store } = await harness({
      userId: 'wxid_owner',
      contextToken: 'ctx-1',
      boundAt: NOW - 1_000
    })
    expect(await drain.drain()).toBe(true)
    expect(fake.sentMessages()).toEqual([
      {
        toUserId: 'wxid_owner',
        text: 'Here is the answer',
        contextToken: 'ctx-1',
        clientId: expect.stringMatching(/^orca-/) as unknown as string
      }
    ])
    expect(acked).toEqual(['d-1'])
    expect(store.getReplyBinding('ilink-1', EXTERNAL_ID)?.contextToken).toBe('ctx-1')
  })

  it('stops without sending when the conversation has no bound context', async () => {
    const { drain, fake, acked, problems } = await harness(null)
    expect(await drain.drain()).toBe(true)
    expect(fake.sentMessages()).toEqual([])
    expect(problems).toEqual(['reply_context_missing'])
    expect(acked).toEqual(['d-1'])
  })

  it('retires a context older than a day instead of guessing', async () => {
    const { drain, fake, problems, store } = await harness({
      userId: 'wxid_owner',
      contextToken: 'ctx-old',
      boundAt: NOW - WEIXIN_REPLY_CONTEXT_TTL_MS - 1
    })
    expect(await drain.drain()).toBe(true)
    expect(fake.sentMessages()).toEqual([])
    expect(problems).toEqual(['reply_context_stale'])
    expect(store.getReplyBinding('ilink-1', EXTERNAL_ID)).toBeNull()
  })

  it('never borrows another conversation: a rebound account user is refused', async () => {
    const { drain, fake, problems } = await harness({
      userId: 'wxid_someone_else',
      contextToken: 'ctx-other',
      boundAt: NOW - 1_000
    })
    expect(await drain.drain()).toBe(true)
    expect(fake.sentMessages()).toEqual([])
    expect(problems).toEqual(['reply_context_missing'])
  })

  it('retires a refused token and keeps the network case owed for a retry', async () => {
    const first = await harness({
      userId: 'wxid_owner',
      contextToken: 'ctx-1',
      boundAt: NOW - 1_000
    })
    first.fake.failNext('sendmessage', { kind: 'json', ret: 40001, errmsg: 'context expired' })
    expect(await first.drain.drain()).toBe(true)
    expect(first.problems).toEqual(['reply_context_stale'])
    expect(first.acked).toEqual(['d-1'])

    const second = await harness({
      userId: 'wxid_owner',
      contextToken: 'ctx-1',
      boundAt: NOW - 1_000
    })
    second.fake.failNext('sendmessage', { kind: 'http', status: 503 })
    expect(await second.drain.drain()).toBe(false)
    expect(second.acked).toEqual([])
    expect(second.owed).toHaveLength(1)
  })
})
