import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import { larkChatActions } from './lark-actions'
import {
  clearLarkChatMembers,
  type LarkChatClient,
  type LarkChatMembersLookupOptions
} from './lark-chat-members'
import { larkReplyAccount } from './lark-message-text'
import { larkMentionText } from './lark-mentions'
import {
  APP_PIP,
  APP_SCOUT,
  cleanupTopicHarness,
  createTopicHarness,
  type TopicHarnessTracker
} from './__tests__/lark-topic-test-harness'

const SAM = 'ou_member_sam'
const PIP = 'ou_scout_sees_pip'
const OUTSIDER = 'ou_not_in_this_chat'
const TENANT = ['ou_owner_ada', SAM, 'ou_teammate_lin', PIP, 'ou_lee_one']

describe('Feishu/Lark tags in what a bot writes', () => {
  const tracker: TopicHarnessTracker = { dirs: [], servers: [], services: [] }
  afterEach(async () => {
    await cleanupTopicHarness(tracker)
    clearLarkChatMembers()
  })

  type Refusal = { httpStatus: number; code: number; msg: string }
  type Harness = Awaited<ReturnType<typeof createTopicHarness>>
  const start = (
    members: { openId: string; name: string }[] = [],
    chatMembersError?: Refusal,
    messagesById?: Record<string, Record<string, unknown>[]>,
    replyError?: Refusal,
    chatMembersErrors?: Refusal[]
  ) =>
    createTopicHarness(tracker, {
      scout: {
        tenantIds: TENANT,
        chatMembersError,
        chatMembersErrors,
        messagesById,
        replyError,
        chats: [
          { chatId: 'oc_dm', mode: 'p2p', members: [{ openId: 'ou_owner_ada', name: 'Ada' }] },
          {
            chatId: 'oc_topic_grp',
            members: [
              { openId: 'ou_owner_ada', name: 'Ada' },
              { openId: SAM, name: 'Sam' },
              { openId: 'ou_teammate_lin', name: 'Lin' },
              ...members
            ],
            bots: [
              { openId: 'ou_bot_scout', name: 'Scout', appId: APP_SCOUT },
              { openId: PIP, name: 'Pip', appId: APP_PIP }
            ]
          }
        ]
      }
    })

  const cards = (h: Harness): { text: string; summary: string }[] =>
    h.server.ops
      .filter((op) => op.kind !== 'delete' && op.msgType !== 'file')
      .map((op) => {
        const card = JSON.parse(op.content ?? '{}')
        const elements: { tag: string; content?: string }[] = card.body?.elements ?? []
        return {
          text: elements.find((e) => e.tag === 'markdown')?.content ?? '',
          summary: card.config?.summary?.content ?? ''
        }
      })

  /** Asks Scout in the group, then drains `prose` as its answer; returns the card posted for it. */
  async function answer(h: Harness, prose: string) {
    await h.push(APP_SCOUT, { id: 'om_ask', text: '@_user_1 go' })
    await vi.waitFor(() => expect(h.fake.turns).toHaveLength(1))
    h.outbox.rows.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_ask',
      conversation: { source: 'lark', externalId: h.fake.turns[0]!.externalId },
      sessionId: 'sess_scout',
      epoch: 'ep_1',
      messageId: 'm_1',
      queued: false,
      fill: { outcome: 'answered', answerDeliveryId: 'om_ask', prose, filledAt: 1_700_000_002_000 }
    })
    h.service.repliesFilled()
    await vi.waitFor(() => expect(h.outbox.rows).toHaveLength(0))
    return cards(h).at(-1)!
  }

  const context = (h: Harness, mentionRetry?: LarkChatMembersLookupOptions): LocalActionContext =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields `orca lark` reads.
    ({
      bot: h.bots[0],
      runtime: {
        parts: {
          bots: {
            larkHost: mentionRetry
              ? {
                  getRestClient: h.service.getRestClient,
                  stateStore: h.service.stateStore,
                  listAppStates: h.service.listAppStates,
                  mentionRetry
                }
              : h.service
          }
        }
      },
      wakingTarget: null
    }) as unknown as LocalActionContext
  const post = (h: Harness, text: string, mentionRetry?: LarkChatMembersLookupOptions) =>
    larkChatActions.act(
      { verb: 'post', ref: `lark:${APP_SCOUT}:oc_topic_grp`, args: { text } },
      context(h, mentionRetry)
    )

  it('leaves outsiders and everyone as words, so the reply is never refused', async () => {
    const h = await start()
    const card = await answer(
      h,
      `<@${OUTSIDER}|Nora> <at id=${OUTSIDER}></at> <at id=all></at> <@all> <at email=nora@example.com></at> use <at>`
    )
    expect(card.text).toBe(`@Nora @${OUTSIDER} @all @all @nora example.com use <\u200bat>`)
  })

  it('notifies a whole group only when asked to, never for what the text says', async () => {
    const refusal = { httpStatus: 400, code: 230018, msg: 'These operations are NOT allowed.' }
    const h = await start([], undefined, undefined, refusal)
    const say = (place: string, text: string, everyone?: true) =>
      larkChatActions.act(
        { verb: 'post', ref: `lark:${APP_SCOUT}:${place}`, args: { text, everyone } },
        context(h)
      )
    expect(await say('oc_topic_grp::om_root', 'Hi', true)).toMatchObject({
      message: expect.stringMatching(/only its owner and admins.* Nothing sent\.$/)
    })
    for (const [place, text] of [
      ['user:ou_owner_ada', 'Hi'],
      ['oc_dm', 'Hi'],
      ['oc_topic_grp', 'x'.repeat(40_000)]
    ] as const) {
      expect(await say(place, text, true)).toMatchObject({ ok: false })
    }
    expect(h.server.ops).toEqual([])

    await say('oc_topic_grp', '<@all> [<@all>](file:///a.md) <@all|Alice>')
    expect(cards(h).at(-1)!.text).toBe('@all @all @Alice')
    await say('oc_topic_grp', '<@all>', true)
    expect(cards(h).at(-1)).toEqual({ text: '<at id=all></at>\n\n@all', summary: '@All @all' })
  })

  const TAG = `<@${SAM}>`
  const NATIVE = `<at id=${SAM}></at>`
  it.each([
    ['inline code', `run \`${TAG} ${NATIVE}\` ${TAG}`, `run \`${TAG} @Sam\` ${NATIVE}`],
    [
      'a code block',
      `\`\`\`\n${TAG}\n\n${NATIVE}\n\`\`\`\n${TAG}`,
      `\`\`\`\n${TAG}\n\n@Sam\n\`\`\`\n${NATIVE}`
    ],
    ['code never closed', `${TAG}\n\`\`\`\n${NATIVE}`, `${NATIVE}\n\`\`\`\n@Sam`],
    ['a ~~~ block', `~~~\n${TAG}\n~~~\n${TAG}`, `~~~\n${TAG}\n~~~\n${NATIVE}`],
    ['indented code', `so\n\n    ${TAG}\n${TAG}`, `so\n\n    ${TAG}\n${NATIVE}`],
    ['<code>', `<code>${TAG}</code> ${TAG}`, `<code>@Sam</code> ${NATIVE}`],
    [
      'a quote',
      `> ${TAG} broke it\n\n- > ${NATIVE}\n\n${TAG}`,
      `> @Sam broke it\n\n- > @Sam\n\n${NATIVE}`
    ],
    [
      'link text',
      `[ask [${TAG}]](https://example.com/${TAG}) ${TAG}`,
      `[ask [@Sam]](https://example.com/@Sam) ${NATIVE}`
    ],
    [
      'an HTML link',
      `<a href='https://example.com'>${NATIVE}</a> ${TAG}`,
      `<a href='https://example.com'>@Sam</a> ${NATIVE}`
    ],
    ['a backslash', `\\${TAG} ${TAG}`, `@Sam ${NATIVE}`]
  ])('notifies no one from %s', async (_, text, shown) => {
    const h = await start()
    await post(h, text)
    expect(cards(h).at(-1)!.text).toBe(shown)
  })

  const lark = (authedGet: () => Promise<never>) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listing the chat's people is all it calls.
    ({ appId: 'cli_none', authedGet }) as unknown as Parameters<typeof larkMentionText>[0]

  it('never sends Lark a tag for everyone, in code or malformed', async () => {
    const all = [
      '<at id=all></at>',
      '<AT user_id="all">x</at>',
      "<at/id='all'>",
      '<at id="<" id=all></at>',
      '<at email=all>'
    ]
    const text = all
      .flatMap((tag) => [tag, `\`${tag}\``, `\`\`\`\n${tag}\n\`\`\``, `> ${tag}`])
      .join('\n\n')
    const place = { openId: SAM }
    const { markdown, message, plain, mentions } = await larkMentionText(lark(vi.fn()), place, text)
    for (const sent of [markdown, message, plain]) {
      expect(sent).toContain('@all')
      expect(sent).not.toMatch(/<at\b/i)
    }
    expect(mentions).toEqual({
      rendered: { count: 0, ids: [] },
      degraded: { count: 0, ids: [], reasons: [] }
    })
  })

  const memberLark = (
    authedGet: (path: string, options?: unknown) => Promise<unknown>
  ): LarkChatClient =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listing the chat's people is all it calls.
    ({ appId: 'cli_members', authedGet, listChatMembers: vi.fn() }) as unknown as LarkChatClient
  const membersOk = {
    data: {
      users: [{ member_id: SAM, name: 'Sam' }],
      bots: [],
      has_more: false
    }
  }
  const fastLookup = (sleep: (ms: number) => Promise<void>): LarkChatMembersLookupOptions => ({
    sleep,
    waitMs: 50
  })

  it('retries a transient member list failure and renders the mention', async () => {
    let calls = 0
    const sleeps: number[] = []
    const client = memberLark(async () => {
      calls += 1
      if (calls <= 2) {
        throw new Error('member list temporarily unavailable')
      }
      return membersOk
    })
    const text = await larkMentionText(client, { chatId: 'oc_retry' }, `hi <@${SAM}>`, {
      strictMembers: true,
      memberLookup: fastLookup(async (ms) => {
        sleeps.push(ms)
      })
    })
    expect(calls).toBe(3)
    expect(sleeps).toEqual([2_000, 4_000])
    expect(text.markdown).toBe(`hi <at id=${SAM}></at>`)
    expect(text.mentions).toEqual({
      rendered: { count: 1, ids: [SAM] },
      degraded: { count: 0, ids: [], reasons: [] }
    })
  })

  it('retries a member list timeout and renders the mention once the load finishes', async () => {
    let resolveLoad: (value: unknown) => void = () => {}
    const slowLoad = new Promise((resolve) => {
      resolveLoad = resolve
    })
    const sleeps: number[] = []
    const client = memberLark(() => slowLoad)
    const text = await larkMentionText(client, { chatId: 'oc_slow' }, `hi <@${SAM}>`, {
      strictMembers: true,
      memberLookup: {
        waitMs: 5,
        sleep: async (ms) => {
          sleeps.push(ms)
          resolveLoad(membersOk)
        }
      }
    })
    expect(sleeps).toEqual([2_000])
    expect(text.markdown).toBe(`hi <at id=${SAM}></at>`)
    expect(text.mentions.rendered).toEqual({ count: 1, ids: [SAM] })
  })

  it('reports unavailable members after retries and sends nothing for the post', async () => {
    const sleeps: number[] = []
    const client = memberLark(async () => {
      throw new Error('member list unavailable')
    })
    const text = await larkMentionText(client, { chatId: 'oc_down' }, `hi <@${SAM}>`, {
      strictMembers: true,
      memberLookup: fastLookup(async (ms) => {
        sleeps.push(ms)
      })
    })
    expect(sleeps).toEqual([2_000, 4_000])
    expect(text.mentions).toEqual({
      rendered: { count: 0, ids: [] },
      degraded: { count: 1, ids: [SAM], reasons: [{ id: SAM, reason: 'members_unavailable' }] }
    })

    const h = await start([], { httpStatus: 500, code: 1, msg: 'server error' })
    const posted = await post(h, `hi <@${SAM}>`, {
      sleep: async () => {},
      retryDelaysMs: [0, 0],
      waitMs: 50
    })
    expect(posted).toMatchObject({
      ok: false,
      refusal: 'members_unavailable',
      message: expect.stringContaining(SAM),
      data: {
        mentions: {
          degraded: {
            count: 1,
            ids: [SAM],
            reasons: [{ id: SAM, reason: 'members_unavailable' }]
          }
        }
      }
    })
    expect(h.server.ops).toHaveLength(0)
    expect(h.server.chatMemberRequests.length).toBeGreaterThanOrEqual(3)
  })

  it('keeps an outsider as plain text without retrying or failing', async () => {
    const h = await start()
    const posted = await post(h, `hi <@${OUTSIDER}|Nora>`)
    expect(posted).toMatchObject({
      ok: true,
      result: {
        mentions: {
          rendered: { count: 0, ids: [] },
          degraded: {
            count: 1,
            ids: [OUTSIDER],
            reasons: [{ id: OUTSIDER, reason: 'not_in_chat' }]
          }
        }
      }
    })
    expect(h.server.chatMemberRequests).toHaveLength(1)
    expect(cards(h).at(-1)!.text).toBe('hi @Nora')
  })

  it('reports rendered and degraded mentions with reasons in the post result', async () => {
    const h = await start()
    const posted = await post(h, `hi <@${SAM}> and <@${OUTSIDER}|Nora>`)
    expect(posted).toMatchObject({
      ok: true,
      result: {
        mentions: {
          rendered: { count: 1, ids: [SAM] },
          degraded: {
            count: 1,
            ids: [OUTSIDER],
            reasons: [{ id: OUTSIDER, reason: 'not_in_chat' }]
          }
        }
      }
    })
    expect(cards(h).at(-1)!.text).toBe(`hi <at id=${SAM}></at> and @Nora`)
  })

  it('reports an empty mentions result when the post has no tags', async () => {
    const h = await start()
    const posted = await post(h, 'plain update')
    expect(posted).toMatchObject({
      ok: true,
      result: {
        mentions: {
          rendered: { count: 0, ids: [] },
          degraded: { count: 0, ids: [], reasons: [] }
        }
      }
    })
    expect(h.server.chatMemberRequests).toHaveLength(0)
  })

  it('does not count @all or tags in code, quotes and links as degraded mentions', async () => {
    const text = `\`<@${SAM}>\`\n\n> <@${SAM}>\n\n[<@${SAM}>](https://example.com) <@${SAM}> <@all>`
    const { mentions } = await larkMentionText(lark(vi.fn()), { openId: SAM }, text)
    expect(mentions).toEqual({
      rendered: { count: 1, ids: [SAM] },
      degraded: { count: 0, ids: [], reasons: [] }
    })
  })
})
