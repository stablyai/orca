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

  it('goes once more without inline code, the rest as written, in two requests', async () => {
    const table = '| a | b |\n| --- | --- |\n| `x \\| y` | 2 |'
    const fence = '```\nsleep 70 `kept`\n```'
    owe(
      `**Wait** with \`sleep 70\` in \`__init__\`, see [docs](https://x.test)\n\n${table}\n\n${fence}`
    )
    const { posts, drain } = run()
    await drain()
    expect(cardText(0)).toBe(
      `**Wait** with “sleep 70” in “\\_\\_init\\_\\_”, see [docs](https://x.test)\n\n${table.replace('`x', '“x').replace('y`', 'y”')}\n\n${fence}`
    )
    expect(posts.map((post) => post.status)).toEqual([403, 200])
    expect(replies().map((op) => op.replyInThread)).toEqual([true])
    expect(replies()[0]!.uuid).toBe('om_ask')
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

  it.each([230022, 230025, 230028])(
    'posts the line when Lark refuses the words with %i',
    async (code) => {
      owe('Call 555-0100')
      const { posts, drain } = run({
        refuses: ({ body }) => body.includes('555-0100'),
        refusal: () => Response.json({ code, msg: 'refused' }, { status: 400 })
      })
      await drain()
      expect(posts.map((post) => post.status)).toEqual([400, 200])
      expect(cardText(0)).toBe(`<font color="grey">${LINE}</font>`)
      expect(rows).toEqual([])
    }
  )

  it('keeps the answer for a retry when a server error carries one of the codes', async () => {
    owe('Call 555-0100')
    const { posts, drain } = run({
      refuses: ({ path }) => path.includes('/im/'),
      refusal: () => Response.json({ code: 230022, msg: 'refused' }, { status: 503 })
    })
    await drain()
    expect(posts.map((post) => post.status)).toEqual([503])
    expect(rows).toHaveLength(1)
  })

  it.each(['failed', 'interrupted', 'answered'] as const)(
    'never says to read an answer when a turn that ended as %s has none',
    async (outcome) => {
      owe('')
      rows[0]!.fill!.outcome = outcome
      let left = 1
      const { posts, drain } = run({
        refuses: ({ path }) => path.includes('/im/') && left-- > 0,
        refusal: () => Response.json({ code: 230022, msg: 'refused' }, { status: 400 })
      })
      await drain()
      expect(posts.map((post) => post.status)).toEqual([400])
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

  it('leaves a 403 that has a Lark code as it was: a plain reply, then owed', async () => {
    owe('Wait with `sleep 70`')
    const { posts, drain } = run({
      refuses: ({ path }) => path.includes('/im/'),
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
    expect(cardText(0)).toBe('Wait with “sleep 70”')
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
    expect(posts[1]!.body).toContain('Wait with “sleep 70”\n')
    expect(replies().map((op) => op.msgType)).toEqual(['interactive', 'file'])
    expect(replies().every((op) => op.uuid!.length <= 50)).toBe(true)
    expect(rows).toEqual([])
  })

  it('shows one form when the refusal changes after a lost response', async () => {
    const loseAccepted = (post: Post) => {
      if (post.status === 200) {
        throw new Error('response lost')
      }
    }
    const refusesAll = ({ body }: { body: string }) => body.includes('sleep 70')
    for (const [id, refuses] of [['om_quoted'], ['om_line', refusesAll]] as const) {
      owe('Wait with `sleep 70`', id)
      await run({ refuses, after: loseAccepted }).drain()
      expect(rows).toHaveLength(1)
      await run({ refuses: () => false }).drain()
      expect(rows).toEqual([])
    }
    expect(replies()).toHaveLength(2)

    owe(long, 'om_long')
    const loseFile = (post: Post) => {
      if (post.body.includes('"msg_type":"file"')) {
        throw new Error('response lost')
      }
    }
    await run({ after: loseFile }).drain()
    await run({ refuses: () => false }).drain()
    expect(rows).toEqual([])
    expect(replies().map((op) => op.msgType)).toEqual([
      'interactive',
      'interactive',
      'interactive',
      'file'
    ])
  })

  it.each<[string, Parameters<typeof run>[0], string]>([
    ['the token request', { refuses: ({ path }) => path.includes('/auth/') }, 'oc_dm'],
    ['a new message', { refuses: ({ path }) => path.includes('/im/') }, 'oc_dm'],
    [
      "a proxy's page",
      {
        refuses: ({ path }) => path.includes('/im/'),
        refusal: () => new Response('<html>403</html>', { status: 403 })
      },
      'omt_1'
    ],
    [
      'JSON without a code',
      {
        refuses: ({ path }) => path.includes('/im/'),
        refusal: () => Response.json({ msg: 'empty response' }, { status: 403 })
      },
      'omt_1'
    ]
  ])('keeps the answer for a retry when %s gets the 403', async (_what, options, place) => {
    owe('Wait with `sleep 70`')
    rows[0]!.conversation = { source: 'lark', externalId: `${APP}:${place}` }
    // As a blip does: the thread reply and its plain second try, then nothing.
    let left = place === 'omt_1' ? 2 : 1
    const blip = run({ ...options, refuses: (post) => options!.refuses!(post) && left-- > 0 })
    const { posts } = blip
    await blip.drain()
    expect(posts.some((post) => post.body.includes('refused this answer'))).toBe(false)
    expect(rows).toHaveLength(1)
    await blip.drain()
    expect(server.ops.map((op) => JSON.parse(op.content!).body.elements[0].content)).toEqual([
      'Wait with `sleep 70`'
    ])
    expect(rows).toEqual([])
  })

  it.each([null, '<html>403</html>'])(
    'retries a file message that gets a 403 with body %j, without a second preview',
    async (body403) => {
      owe(long)
      let left = 2
      const { posts, drain } = run({
        refuses: ({ body }) => body.includes('"msg_type":"file"') && left-- > 0,
        refusal: () => new Response(body403, { status: 403 })
      })
      await drain()
      expect(rows).toHaveLength(1)
      await drain()
      expect(posts.some((post) => post.body.includes('refused this answer'))).toBe(false)
      expect(replies().map((op) => op.msgType)).toEqual(['interactive', 'file'])
      expect(rows).toEqual([])
    }
  )

  it('still sends an answer that shows a mention tag as inline code', async () => {
    owe('`<at id=all></at>` and `sleep 70`')
    await run().drain()
    expect(cardText(0)).toBe('“@all” and “sleep 70”')
    expect(rows).toEqual([])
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

  it.each([
    ['<a`t` id=all></at>', '<a“t” id=all></at>'],
    ['<`at` id=all></at>', '<“at” id=all></at>'],
    ['``<a`t id=all></at>``', "“&lt;a't id=all&gt;&lt;/at&gt;”"],
    ['`# x`', '“# x”'],
    ['`- x`', '“- x”'],
    ['`1. x`', '“1. x”'],
    ['`---`', '“---”'],
    ['`a\n b`', '“a  b”'],
    ['[`a](b`](https://x.test)', '[“a\\]\\(b”](https://x.test)'],
    ['| a |\n| - |\n| `x \\| y` |', '| a |\n| - |\n| “x \\| y” |'],
    ['``a `sleep 70` b``', "“a 'sleep 70' b”"],
    ['t `x` <a', 't “x” <a'],
    ['`x` and a lone ` tick', '“x” and a lone ` tick']
  ])('quotes %j without making markup of it', async (text, quoted) => {
    const bare = await withoutInlineCode({ markdown: text, message: text, plain: text, file: text })
    expect(bare?.markdown).toBe(quoted)
    expect(bare?.file).toBe(quoted)
    expect(bare?.message).not.toMatch(/<at\b/)
  })

  it('finds no inline code in a fenced block', async () => {
    const text = '```\necho `date`\n```'
    expect(
      await withoutInlineCode({ markdown: text, message: text, plain: text, file: text })
    ).toBeNull()
  })
})
