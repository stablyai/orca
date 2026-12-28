// Lark's gateway answers some words (`sleep 70` as inline code) with an empty HTTP 403.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fitsLarkPlainMessage } from '#shared/connectors/lark-message-size'
import type { LarkRegion } from '../../shared/connector-bot-lark-contract'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { makeFakeJournal } from './__tests__/fake-reply-journal'
import { larkReplyAccount } from './lark-message-text'
import { LarkReplyDrainer } from './lark-reply-drainer'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const APP = 'cli_a1b2c3d4e5f60001'
const GATEWAY_REFUSES = /(?<!`)`[^`\n]*sleep \d+[^`\n]*`(?!`)/

type Post = { path: string; body: string; status: number }

describe('an answer whose words Lark refuses', () => {
  let server: FakeLarkServer
  const stops: (() => void)[] = []

  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    server = new FakeLarkServer()
    server.registerApp({
      appId: APP,
      appSecret: 'sec_test_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      chats: [{ chatId: 'oc_1', members: [{ openId: 'ou_1', name: 'Pat' }] }]
    })
    await server.start()
  })

  afterEach(async () => {
    stops.splice(0).forEach((stop) => stop())
    await server.close()
    vi.restoreAllMocks()
  })

  const { rows, journal } = makeFakeJournal()
  beforeEach(() => void rows.splice(0))

  const owe = (prose: string, deliveryId = 'om_ask', larkPlain?: true, container = 'omt_1'): void =>
    void rows.push({
      account: larkReplyAccount(APP),
      deliveryId,
      conversation: { source: 'lark', externalId: `${APP}:${container}` },
      sessionId: 's1',
      epoch: 'e1',
      messageId: deliveryId,
      queued: false,
      fill: { outcome: 'answered', prose, answerDeliveryId: deliveryId, filledAt: 1, larkPlain }
    })

  /** One run of the app: a new one on the same rows is a restart. */
  function run(
    options: {
      refuses?: (post: Omit<Post, 'status'>) => boolean
      after?: (post: Post) => void
      region?: LarkRegion
      refusal?: (body: string) => Response
    } = {}
  ) {
    const refuses = options.refuses ?? (({ body }) => GATEWAY_REFUSES.test(body))
    const posts: Post[] = []
    const fetchImpl: typeof fetch = async (url, init) => {
      const { pathname: path } = new URL(String(url))
      if (init?.method !== 'POST' || !/\/(im|auth)\//.test(path)) {
        return fetch(url, init)
      }
      const body = await new Response(init.body).text()
      const response = refuses({ path, body })
        ? (options.refusal?.(body) ?? new Response(null, { status: 403 }))
        : await fetch(url, init)
      if (path.includes('/im/')) {
        posts.push({ path, body, status: response.status })
        options.after?.(posts.at(-1)!)
      }
      return response
    }
    const stateStore = new LarkStateStore(':memory:')
    stateStore.upsertThread({
      appId: APP,
      threadId: 'omt_1',
      rootMessageId: 'om_root',
      chatId: 'oc_1',
      botId: 'bot_1'
    })
    const client = new LarkRestClient({
      appId: APP,
      appSecret: 'sec_test_1',
      region: options.region ?? 'lark',
      baseUrl: server.baseUrl,
      fetchImpl
    })
    const drainer = new LarkReplyDrainer({
      stateStore,
      getClient: () => client,
      listConnectedAppIds: () => [APP],
      getBotNameForApp: () => 'Scout',
      replyJournal: () => journal,
      replyInThreadDisabled: new Set(),
      recallStatusCard: async () => {},
      retryBaseMs: 60_000
    })
    stops.push(() => (drainer.stop(), stateStore.close()))
    return { posts, drain: () => drainer.drain(APP) }
  }

  const replies = () => server.ops.filter((op) => op.kind === 'reply')
  const cardText = (index: number): string =>
    JSON.parse(replies()[index]!.content!).body.elements[0].content

  it('keeps a notice owed when mentions take a queued plain reply over budget', async () => {
    const text = `${'x'.repeat(24540)} <@ou_1> <@ou_1>`
    expect(fitsLarkPlainMessage(text)).toBe(true)
    owe(text, 'om_copy', true)
    const blocked = run({ refuses: ({ path }) => path.includes('/im/') })
    await blocked.drain()
    expect(blocked.posts.map((post) => post.status)).toEqual([403])
    expect(blocked.posts[0]?.body).not.toContain('xxxxxxxxxx')
    expect(rows).toHaveLength(1)
    await run().drain()
    expect(replies().map((op) => op.msgType)).toEqual(['interactive'])
    expect(replies()[0]?.content).not.toContain('ou_1')
    expect(replies()[0]?.content).not.toContain('xxxxxxxxxx')
    expect(server.uploads).toEqual([])
    expect(rows).toEqual([])
  })

  it.each([230022, 230025, 230028, 230099])(
    'keeps the plain reply owed when its refusal notice is blocked (%i)',
    async (code) => {
      owe('private words', 'om_copy', true)
      const blocked = run({
        refuses: ({ path }) => path.includes('/im/'),
        refusal: (body) =>
          Response.json(
            { code: body.includes('private words') ? 230022 : code, msg: 'blocked' },
            { status: 400 }
          )
      })
      await blocked.drain()
      expect(blocked.posts).toHaveLength(2)
      expect(blocked.posts[1]?.body).not.toContain('private words')
      expect(rows).toHaveLength(1)
      await run({ refuses: ({ body }) => body.includes('private words') }).drain()
      expect(replies().map((op) => op.msgType)).toEqual(['interactive'])
      expect(cardText(0)).not.toContain('private words')
      expect(rows).toEqual([])
    }
  )

  it('only retires a direct plain reply refused with an empty 403 after a safe notice', async () => {
    owe('private words', 'om_copy', true, 'oc_1')
    const sender = run({ refuses: ({ body }) => body.includes('private words') })
    await sender.drain()
    expect(sender.posts.map(({ path, status }) => [path, status])).toEqual([
      ['/open-apis/im/v1/messages', 403],
      ['/open-apis/im/v1/messages', 200]
    ])
    expect(sender.posts[1]?.body).toContain('"interactive"')
    expect(sender.posts[1]?.body).not.toContain('private words')
    expect(rows).toEqual([])
  })

  it('does not turn a proxy rejection into a refusal notice for a direct plain reply', async () => {
    owe('private words', 'om_copy', true, 'oc_1')
    const sender = run({
      refuses: ({ body }) => body.includes('private words'),
      refusal: () => new Response('proxy unavailable', { status: 403 })
    })
    await sender.drain()
    expect(sender.posts.map(({ status }) => status)).toEqual([403])
    expect(rows).toHaveLength(1)
  })

  it('retains the ordinary card retry outside the thread on a message-type rejection', async () => {
    owe('ordinary answer')
    const sender = run({
      refuses: ({ body }) => body.includes('"reply_in_thread":true'),
      refusal: () => Response.json({ code: 230054, msg: 'not allowed' }, { status: 400 })
    })
    await sender.drain()
    expect(sender.posts.map(({ status }) => status)).toEqual([400, 200])
    expect(replies().map((op) => op.msgType)).toEqual(['interactive'])
    expect(rows).toEqual([])
  })

  it.each([true, false])(
    'falls back to a plain notice once on 230054 (lost response: %s)',
    async (lost) => {
      owe('private words', 'om_copy', true)
      const sender = run({
        after: ({ status }) => {
          if (lost && status === 200) {
            throw new Error('response lost')
          }
        },
        refuses: ({ body }) => body.includes('private words') || body.includes('"interactive"'),
        refusal: (body) =>
          Response.json(
            {
              code: body.includes('"interactive"') ? 230054 : 230022,
              msg: body.includes('"interactive"') ? 'message type not allowed' : 'blocked'
            },
            { status: 400 }
          )
      })
      await sender.drain()
      expect(sender.posts).toHaveLength(3)
      const sent = replies()
      expect(sent.map((op) => op.msgType)).toEqual(['text'])
      const postedText: unknown = JSON.parse(sent[0]!.content!).text
      expect(typeof postedText === 'string' && postedText.length > 0).toBe(true)
      expect(postedText).not.toContain('private words')
      if (lost) {
        expect(rows).toHaveLength(1)
        await run().drain()
        expect(replies()).toHaveLength(1)
      }
      expect(rows).toEqual([])
    }
  )

  it('redacts a queued plain answer before sending without trimming its literal text', async () => {
    const marker = ['eyJFAKEheader1', 'eyJFAKEpayload2', 'FAKE_signature-3'].join('.')
    owe(`  Copy **004** ${marker}  `, 'om_copy', true)
    await run().drain()
    expect(replies().map((op) => [op.msgType, JSON.parse(op.content!).text])).toEqual([
      ['text', '  Copy **004** [login token removed]  ']
    ])
    expect(rows).toEqual([])
  })

  it('keeps a blocked plain message owed without retrying its words outside the thread', async () => {
    owe('Copy **004**', 'om_copy', true)
    const blocked = run({ refuses: ({ path }) => path.includes('/im/') })
    await blocked.drain()
    expect(blocked.posts.map((post) => post.status)).toEqual([403, 403])
    expect(blocked.posts[1]?.body).not.toContain('Copy **004**')
    expect(rows).toHaveLength(1)
    await run().drain()
    expect(replies().map((op) => [op.msgType, JSON.parse(op.content!).text])).toEqual([
      ['text', 'Copy **004**']
    ])
    expect(rows).toEqual([])
  })

  it.each([230022, 230025, 230028, 230054, 403])(
    'reports a refused plain reply before retiring it (%i)',
    async (code) => {
      owe('private words', 'om_copy', true)
      const sender = run({
        refuses: ({ body }) => body.includes('private words'),
        refusal: () =>
          code === 403
            ? new Response(null, { status: 403 })
            : Response.json({ code, msg: 'blocked' }, { status: 400 })
      })
      await sender.drain()
      expect(sender.posts).toHaveLength(2)
      expect(replies().map((op) => op.msgType)).toEqual(['interactive'])
      expect(cardText(0)).not.toContain('private words')
      expect(rows).toEqual([])
    }
  )

  it('stays owed while even the line is refused, then arrives as written', async () => {
    owe('Wait with `git status`')
    const blocked = run({ refuses: ({ path }) => path.includes('/im/') })
    await blocked.drain()
    expect(blocked.posts.map((post) => post.status)).toEqual([403, 403, 403])
    expect(rows).toHaveLength(1)
    await run().drain()
    expect(replies()).toHaveLength(1)
    expect(cardText(0)).toBe('Wait with `git status`')
    expect(rows).toEqual([])
  })

  it('arrives once when the app stops after the refusal, or after a post whose reply is lost', async () => {
    owe('Wait with `sleep 70`')
    const lose = (status: number) => (post: Post) => {
      if (post.status === status) {
        throw new Error('stopped here')
      }
    }
    await run({ after: lose(403) }).drain()
    expect(replies()).toHaveLength(0)
    await run({ after: lose(200) }).drain()
    expect(replies()).toHaveLength(1)
    expect(rows).toHaveLength(1)
    await run().drain()
    expect(rows).toEqual([])
    expect(replies()).toHaveLength(1)
    expect(cardText(0)).toBe('Wait with “sleep 70”')
  })

  it('tags nobody in the text Lark gets when it refuses the quoted card too', async () => {
    owe('<`at` user_id="all">all</at> ``<a`t user_id="all">all</at>`` `sleep 70`')
    const { drain } = run({
      refuses: ({ body }) => body.includes('"interactive"'),
      refusal: (body) =>
        GATEWAY_REFUSES.test(body)
          ? new Response(null, { status: 403 })
          : Response.json({ code: 230099, msg: 'Failed to create card content' }, { status: 400 })
    })
    await drain()
    expect(replies().map((op) => [op.msgType, JSON.parse(op.content!).text])).toEqual([
      ['text', '<“at” user_id="all">all</at> “<a\'t user_id="all">all</at>” “sleep 70”']
    ])
    expect(rows).toEqual([])
  })
})
