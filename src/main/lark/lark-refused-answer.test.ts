// Lark's gateway answers some words (`sleep 70` as inline code) with an empty HTTP 403.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
      botName: 'Scout'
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

  const owe = (prose: string, deliveryId = 'om_ask'): void =>
    void rows.push({
      account: larkReplyAccount(APP),
      deliveryId,
      conversation: { source: 'lark', externalId: `${APP}:omt_1` },
      sessionId: 's1',
      epoch: 'e1',
      messageId: deliveryId,
      queued: false,
      fill: { outcome: 'answered', prose, answerDeliveryId: deliveryId, filledAt: 1 }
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

  const typeRefusal = () =>
    Response.json({ code: 230054, msg: 'type not allowed' }, { status: 400 })
  const typesOf = (posts: Post[]) =>
    posts.flatMap(({ path, body }) =>
      path.endsWith('/reply') ? [JSON.parse(body)].map((sent) => sent.msg_type) : []
    )

  it('arrives once as a card in a chat that takes no text messages', async () => {
    owe('SF1234567890')
    const takesNoText = {
      refuses: ({ body }: { body: string }) => body.includes('"msg_type":"text"'),
      refusal: typeRefusal
    }
    const loseAnswer = (post: Post) => {
      if (post.status === 200) {
        throw new Error('stopped here')
      }
    }
    await run({ ...takesNoText, after: loseAnswer }).drain()
    expect(rows).toHaveLength(1)
    await run(takesNoText).drain()
    expect(replies()).toHaveLength(1)
    expect(cardText(0)).toBe('SF1234567890')
    expect(rows).toEqual([])
  })

  it('stays in the topic when only the topic takes no text messages', async () => {
    owe('SF1234567890')
    owe('**Packed**', 'om_next')
    const { drain, posts } = run({
      refuses: ({ body }) =>
        body.includes('"msg_type":"text"') && body.includes('"reply_in_thread":true'),
      refusal: typeRefusal
    })
    await drain()
    expect(typesOf(posts)).toEqual(['text', 'interactive', 'interactive'])
    expect(posts.every(({ body }) => body.includes('"reply_in_thread":true'))).toBe(true)
  })

  it('leaves a topic that takes no cards, so a formatted answer is not lost', async () => {
    owe('**Packed**')
    const { drain } = run({
      refuses: ({ body }) =>
        body.includes('"msg_type":"interactive"') && body.includes('"reply_in_thread":true'),
      refusal: typeRefusal
    })
    await drain()
    expect(replies()).toHaveLength(1)
    expect(cardText(0)).toBe('**Packed**')
  })

  it('uploads and tries a long answer once in a chat that takes no cards', async () => {
    owe(`Run \`cmd\` ${'x'.repeat(28 * 1024)}`)
    const { drain, posts } = run({
      refuses: ({ body }) => body.includes('"msg_type":"interactive"'),
      refusal: typeRefusal
    })
    await drain()
    // In the topic, then outside it.
    expect(typesOf(posts)).toEqual(['interactive', 'interactive'])
    expect(server.uploads).toHaveLength(1)
  })

  it.each([
    ['plain', 'SF1234567890', ['text', 'interactive', 'interactive']],
    ['formatted', '**Run** `cmd`', ['interactive', 'text', 'text', 'interactive']]
  ])('changes the type of a %s answer once, then says it was refused', async (_, prose, types) => {
    owe(prose)
    const { drain, posts } = run({
      refuses: ({ body }) => body.includes('"msg_type":"text"') || /SF1234567890|Run/.test(body),
      refusal: (body) =>
        body.includes('"msg_type":"text"')
          ? typeRefusal()
          : Response.json({ code: 230099, msg: 'Failed to create card content' }, { status: 400 })
    })
    await drain()
    expect(typesOf(posts)).toEqual(types)
    expect(cardText(0)).toContain('refused this answer')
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
