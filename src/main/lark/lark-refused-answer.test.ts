// Lark's gateway answers some words (`sleep 70` as inline code) with an empty HTTP 403.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LarkRegion } from '../../shared/connector-bot-lark-contract'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { makeFakeJournal } from './__tests__/fake-reply-journal'
import { withoutInlineCode } from './lark-answer-markdown'
import { larkReplyAccount } from './lark-message-text'
import { LarkReplyDrainer } from './lark-reply-drainer'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const APP = 'cli_a1b2c3d4e5f60001'
const GATEWAY_REFUSES = /(?<!`)`[^`\n]*sleep \d+[^`\n]*`(?!`)/
const LINE = 'Lark refused this answer. Read it in Orca.'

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
      refusal?: () => Response
    } = {}
  ) {
    const refuses = options.refuses ?? (({ body }) => GATEWAY_REFUSES.test(body))
    const posts: Post[] = []
    const fetchImpl: typeof fetch = async (url, init) => {
      const { pathname: path } = new URL(String(url))
      if (init?.method !== 'POST' || !path.includes('/im/')) {
        return fetch(url, init)
      }
      const body = await new Response(init.body).text()
      const response = refuses({ path, body })
        ? (options.refusal?.() ?? new Response(null, { status: 403 }))
        : await fetch(url, init)
      posts.push({ path, body, status: response.status })
      options.after?.(posts.at(-1)!)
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

  it('goes once more without inline code, the rest as written, in two requests', async () => {
    const table = '| a | b |\n| --- | --- |\n| `x \\| y` | 2 |'
    const fence = '```\nsleep 70 `kept`\n```'
    owe(
      `**Wait** with \`sleep 70\` in \`__init__\`, see [docs](https://x.test)\n\n${table}\n\n${fence}`
    )
    const { posts, drain } = run()
    await drain()
    expect(cardText(0)).toBe(
      `**Wait** with sleep 70 in \\_\\_init\\_\\_, see [docs](https://x.test)\n\n${table.replaceAll('`', '')}\n\n${fence}`
    )
    expect(posts.map((post) => post.status)).toEqual([403, 200])
    expect(replies().map((op) => op.replyInThread)).toEqual([true])
    expect(replies()[0]!.uuid).toMatch(/^act:[0-9a-f]{32}:bare$/)
    expect(rows).toEqual([])
  })

  it.each<[LarkRegion, string]>([
    ['lark', LINE],
    ['feishu', 'Feishu refused this answer. Read it in Orca.']
  ])('posts one line when %s refuses it twice', async (region, line) => {
    owe('Wait with `sleep 70`')
    const { posts, drain } = run({ region, refuses: ({ body }) => body.includes('sleep 70') })
    await drain()
    expect(posts.map((post) => post.status)).toEqual([403, 403, 200])
    expect(cardText(0)).toBe(`<font color="grey">${line}</font>`)
    expect(rows).toEqual([])
  })

  it.each(['Wait with sleep 70', '```\nsleep 70\n```'])(
    'goes straight to the line when there is no inline code: %j',
    async (prose) => {
      owe(prose)
      const { posts, drain } = run({ refuses: ({ body }) => body.includes('sleep 70') })
      await drain()
      expect(posts.map((post) => post.status)).toEqual([403, 200])
      expect(cardText(0)).toContain(LINE)
      expect(rows).toEqual([])
    }
  )

  it('stays owed while even the line is refused, then arrives as written', async () => {
    owe('Wait with `git status`')
    const blocked = run({ refuses: () => true })
    await blocked.drain()
    expect(blocked.posts.map((post) => post.status)).toEqual([403, 403, 403])
    expect(rows).toHaveLength(1)
    await run().drain()
    expect(replies()).toHaveLength(1)
    expect(cardText(0)).toBe('Wait with `git status`')
    expect(rows).toEqual([])
  })

  it('leaves a 403 that has a Lark code as it was: a plain reply, then owed', async () => {
    owe('Wait with `sleep 70`')
    const { posts, drain } = run({
      refuses: () => true,
      refusal: () => Response.json({ code: 230027, msg: 'No permission' }, { status: 403 })
    })
    await drain()
    expect(posts.map((post) => post.status)).toEqual([403, 403])
    expect(posts.map((post) => post.body.includes('reply_in_thread'))).toEqual([true, false])
    expect(replies()).toEqual([])
    expect(rows).toHaveLength(1)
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
    expect(cardText(0)).toBe('Wait with sleep 70')
  })

  const long = `Wait with \`sleep 70\`\n\n${'x'.repeat(26_000)}`

  it('uploads reply.md without inline code and posts each part once', async () => {
    owe(long)
    const { posts, drain } = run()
    await drain()
    expect(posts.map(({ path, status }) => [path.split('/').at(-1), status])).toEqual([
      ['files', 403],
      ['files', 200],
      ['reply', 200],
      ['reply', 200]
    ])
    expect(posts[1]!.body).toContain('Wait with sleep 70\n')
    expect(replies().map((op) => op.msgType)).toEqual(['interactive', 'file'])
    expect(replies().every((op) => op.uuid!.length <= 50)).toBe(true)
    expect(rows).toEqual([])
  })

  it('does not post the preview again when Lark refuses the file message after it', async () => {
    owe(long)
    const { drain } = run({
      refuses: ({ body }) => GATEWAY_REFUSES.test(body) || body.includes('"msg_type":"file"')
    })
    await drain()
    expect(replies()).toHaveLength(2)
    expect(cardText(0)).toContain('Wait with sleep 70')
    expect(cardText(1)).toContain(LINE)
    expect(rows).toEqual([])
  })

  it('leaves no backtick of a double-backtick span, and a fenced one alone', async () => {
    const forms = (text: string) => ({ markdown: text, message: text, plain: text, file: text })
    expect(await withoutInlineCode(forms('a ``b `sleep 70` c`` d'))).toEqual(
      forms('a b sleep 70 c d')
    )
    expect(await withoutInlineCode(forms('```\necho `date`\n```'))).toBeNull()
  })
})
