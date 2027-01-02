import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import { larkChatActions } from './lark-actions'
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
  afterEach(() => cleanupTopicHarness(tracker))

  type Refusal = { httpStatus: number; code: number; msg: string }
  type Harness = Awaited<ReturnType<typeof createTopicHarness>>
  const start = (
    members: { openId: string; name: string }[] = [],
    chatMembersError?: Refusal,
    messagesById?: Record<string, Record<string, unknown>[]>,
    replyError?: Refusal
  ) =>
    createTopicHarness(tracker, {
      scout: {
        tenantIds: TENANT,
        chatMembersError,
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

  const context = (h: Harness): LocalActionContext =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields `orca lark` reads.
    ({
      bot: h.bots[0],
      runtime: {
        parts: {
          bots: {
            larkHost: h.service
          }
        }
      },
      wakingTarget: null
    }) as unknown as LocalActionContext
  const post = (h: Harness, text: string) =>
    larkChatActions.act(
      { verb: 'post', ref: `lark:${APP_SCOUT}:oc_topic_grp`, args: { text } },
      context(h)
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

  it('still notifies someone in the group when its member list cannot be read', async () => {
    const h = await start([], { httpStatus: 503, code: 1, msg: 'busy' })
    expect(await post(h, `Ready <@${SAM}>`)).toMatchObject({ ok: true })
    expect(cards(h).at(-1)!.text).toBe(`Ready <at id=${SAM}></at>`)

    const sent = await post(h, `Ready <@${SAM}> <@${OUTSIDER}|Nora>`)
    expect(cards(h).at(-1)!.text).toBe(`Ready @${SAM} @Nora`)
    expect(sent).toMatchObject({
      ok: true,
      result: { note: expect.stringContaining(`${SAM}, ${OUTSIDER}`) }
    })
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
      'a local link',
      `[${TAG}](file:///a.md) <file:///a/%3C%40${SAM}%3E> ${TAG}`,
      `@Sam @Sam ${NATIVE}`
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
    const { markdown, message, plain } = await larkMentionText(lark(vi.fn()), place, text)
    for (const sent of [markdown, message, plain]) {
      expect(sent).toContain('@all')
      expect(sent).not.toMatch(/<at\b/i)
    }
  })
})
