import { describe, expect, it, vi } from 'vitest'
import { readLarkFetchedMessage } from './lark-merge-forward'
import { formatLarkListedMessage } from './lark-message-text'
import { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import { LarkStateStore } from './lark-state-store'
import { clearLarkTopicHistoryCache, readLarkTopicHistory } from './lark-topic-history'

const APP = 'cli_scout'
const CHAT = 'oc_ops'
const mention = (place: number, id: string, name: string) => ({
  key: `@_user_${place}`,
  id,
  id_type: 'open_id',
  name
})
type Mention = ReturnType<typeof mention>
type Form = { content: unknown; mentions?: Mention[] }
type Card = { id: string; from?: string; normal: Form; original: Form }

// As Lark answers: a normal read of a Card 2.0 holds a picture and no mentions; the original has the
// sending app's ids in its text, ours in `mentions`, no entry for @all, and no name for a bot.
const noWords = (title: string | null = null) => ({
  title,
  elements: [
    [
      { tag: 'img', image_key: 'img_v3_placeholder' },
      { tag: 'text', text: ' ' },
      { tag: 'text', text: '' }
    ]
  ]
})
const card2 = (...lines: string[]) => ({
  schema: '2.0',
  config: { enable_forward_interaction: false, streaming_mode: false },
  body: {
    elements: lines.map((content, i) => ({ tag: 'markdown', element_id: `_${i + 2}`, content }))
  }
})
const card2Of = (id: string, line: string, mentions: Mention[]): Card => ({
  id,
  normal: { content: noWords() },
  original: { content: card2(line), mentions }
})

const ANSWER = card2Of(
  'om_answer',
  'Ask <at id=ou_pips_sam></at> and @all, then <at id=ou_pips_scout></at>, not `<at id=ou_x></at>`',
  [mention(1, 'ou_sam', 'Sam'), mention(2, 'ou_scout', '')]
)
const ANSWER_WORDS = 'Ask @Sam and @all, then @Scout, not `<at id=ou_x></at>`'
// Card 1.0: Lark drops a text that has fields beside it from the original, so its own form is kept.
const PEOPLE_CARD: Card = {
  id: 'om_people',
  normal: {
    content: {
      title: 'Build',
      elements: [
        [
          { tag: 'text', text: 'Ask ' },
          { tag: 'at', user_id: '@_user_1', user_name: 'Sam' }
        ]
      ]
    },
    mentions: [mention(1, 'ou_sam', 'Sam')]
  },
  original: {
    content: {
      header: { title: { tag: 'plain_text', content: 'Build' } },
      elements: [
        { tag: 'div', fields: [{ is_short: true, text: { tag: 'lark_md', content: 'Env: prod' } }] }
      ]
    },
    mentions: []
  }
}
// Card 1.0 naming a bot: Lark's own form marks its place, so nothing there can be mixed up.
const BOT_CARD: Card = {
  id: 'om_bot',
  normal: {
    content: {
      title: 'Kettle',
      elements: [
        [
          { tag: 'text', text: 'Ask ' },
          { tag: 'at', user_id: '@_user_1', user_name: '' },
          { tag: 'text', text: 'today' }
        ]
      ]
    },
    mentions: [mention(1, 'ou_pip', '')]
  },
  original: {
    content: { elements: [{ tag: 'markdown', content: 'Ask <at id=ou_ci_pip></at>' }] },
    mentions: [mention(1, 'ou_pip', '')]
  }
}
const TEMPLATE_CARD: Card = {
  id: 'om_template',
  normal: { content: { title: null, elements: [[{ tag: 'text', text: 'Service restored' }]] } },
  original: { content: { type: 'template', data: { template_id: 'AAq1' } } }
}
const LONG_CARD = card2Of('om_long', `${'x'.repeat(1_985)} <at id=ou_pips_sam></at> tail`, [
  mention(1, 'ou_sam', 'Sam')
])

function setup(
  cards: Card[],
  onOriginal: () => Promise<Response | void> = async () => {},
  onMembers?: (pageToken: string | null) => Promise<object>
) {
  clearLarkTopicHistoryCache()
  const ok = (data: object) => Response.json({ code: 0, ...data })
  const client = new LarkRestClient({
    appId: APP,
    appSecret: 'sec',
    region: 'lark',
    fetchImpl: async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/tenant_access_token/internal')) {
        return ok({ tenant_access_token: 't', expire: 7200 })
      }
      if (url.pathname.endsWith('/members/list')) {
        if (onMembers) {
          return ok({ data: await onMembers(url.searchParams.get('page_token')) })
        }
        const bots = [
          { member_id: 'ou_scout', name: 'Scout', app_id: APP },
          { member_id: 'ou_pip', name: 'Pip', app_id: 'cli_pip' }
        ]
        return ok({ data: { users: [], bots, has_more: false } })
      }
      const original = url.searchParams.get('card_msg_content_type') === 'user_card_content'
      const refused = original ? await onOriginal() : undefined
      const items = cards.map((card, i) => {
        const form = original ? card.original : card.normal
        return {
          message_id: card.id,
          chat_id: CHAT,
          msg_type: 'interactive',
          create_time: String(1_700_000_000_000 + i),
          sender: card.from
            ? { id: card.from, id_type: 'open_id', sender_type: 'user' }
            : { id: 'cli_other', id_type: 'app_id', sender_type: 'app' },
          body: { content: JSON.stringify(form.content) },
          ...(form.mentions ? { mentions: form.mentions } : {})
        }
      })
      const one = items.filter((item) => url.pathname.endsWith(`/${item.message_id}`))
      const forward = { message_id: 'om_forward', msg_type: 'merge_forward' }
      const listed = url.pathname.endsWith('/om_forward')
        ? [forward, ...items]
        : one.length > 0
          ? one
          : items.toReversed()
      return refused ?? ok({ data: { items: listed, has_more: false } })
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields these readers use.
  const routed = {
    app: { appId: APP, ownerOpenId: 'ou_ada', ownerName: 'Ada', botOpenId: 'ou_scout' },
    bot: { members: [] },
    event: {
      messageId: 'om_ask',
      chatId: CHAT,
      threadId: 'omt_1',
      rootId: cards[0]!.id,
      createTime: '1700000009000',
      senderOpenId: 'ou_ada',
      mentions: []
    }
  } as unknown as LarkRoutedMessage
  const stateStore = new LarkStateStore(':memory:')
  const history = async (timeoutMs?: number) => {
    const result = await readLarkTopicHistory({ client, routed, stateStore, timeoutMs })
    return result.status === 'ok' ? result.items.map((i) => 'text' in i && i.text) : result.error
  }
  const senders = async () => {
    const result = await readLarkTopicHistory({ client, routed, stateStore })
    return result.status === 'ok' ? result.items.map((i) => 'name' in i && i.name) : result.error
  }
  const fetched = async (id: string) => {
    const items = await client.getMessage(id)
    return (await readLarkFetchedMessage({ client, routed, stateStore }, items, items[0]!)).text
  }
  return { history, senders, fetched }
}

describe('Feishu/Lark cards as their sender wrote them', () => {
  it('gives the words and names of an answer in history, quoted and forwarded', async () => {
    const { history, fetched } = setup([ANSWER])
    expect(await history()).toEqual([ANSWER_WORDS])
    expect(await fetched('om_answer')).toBe(ANSWER_WORDS)
    expect(await fetched('om_forward')).toBe(
      `- [2023-11-14T22:13:20.000Z] cli_other: ${ANSWER_WORDS}`
    )
  })

  it('reads a Card 1.0 and a template card no worse than Lark’s own form', async () => {
    const { history } = setup([PEOPLE_CARD, BOT_CARD, TEMPLATE_CARD])
    expect(await history()).toEqual([
      'Build\nAsk @Sam',
      'Kettle\nAsk @Pip today',
      'Service restored'
    ])
  })

  it('fills names in before it cuts a long card', async () => {
    expect(await setup([LONG_CARD]).history()).toEqual([`${'x'.repeat(1_985)} @Sam tail`])
  })

  it('keeps every message when the original cards are refused or slow', async () => {
    const refused = setup([ANSWER, PEOPLE_CARD], async () =>
      Response.json({ code: 99992402, msg: 'field validation failed' }, { status: 400 })
    )
    expect(await refused.history()).toEqual(['[card]', 'Build\nAsk @Sam'])
    const slow = setup([ANSWER, PEOPLE_CARD], () => new Promise(() => {}))
    expect(await slow.history(500)).toEqual(['[card]', 'Build\nAsk @Sam'])
  })

  it('keeps every message, with the names read so far, when the member list is slow', async () => {
    vi.useFakeTimers()
    try {
      const { senders } = setup(
        [
          { ...PEOPLE_CARD, from: 'ou_first' },
          { ...TEMPLATE_CARD, from: 'ou_last' }
        ],
        undefined,
        async (pageToken) => {
          await new Promise((resolve) => setTimeout(resolve, 1_500))
          return pageToken
            ? { users: [{ member_id: 'ou_last', name: 'Lin' }], has_more: false }
            : {
                users: [{ member_id: 'ou_first', name: 'Kim' }],
                has_more: true,
                page_token: 'p2'
              }
        }
      )
      const first = senders()
      await vi.advanceTimersByTimeAsync(2_000)
      expect(await first).toEqual(['Kim', 'ou_last'])
      await vi.advanceTimersByTimeAsync(1_000)
      expect(await senders()).toEqual(['Kim', 'Lin'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('names tags by their place, and never guesses when they do not line up', () => {
    const read = (content: string, mentions: { key: string; openId: string; name: string }[]) =>
      formatLarkListedMessage(
        { msgType: 'interactive', bodyContent: JSON.stringify(card2(content)), mentions },
        { mentionNames: new Map([['ou_ada', 'Ada']]) }
      )
    const sam = { key: '@_user_1', openId: 'ou_sam', name: 'Sam' }
    const lin = { key: '@_user_2', openId: 'ou_lin', name: 'Lin' }
    expect(
      read('<at id=ou_a></at>, <at id=all></at>, <at id=ou_b></at>, @_user_1', [sam, lin])
    ).toBe('@Sam, @all, @Lin, @_user_1')
    expect(read('<at id=ou_a></at> or <at id=ou_ada></at>', [sam])).toBe(
      '<at id=ou_a></at> or @Ada'
    )
    expect(read('<at id=ou_a></at>', [sam, lin])).toBe('<at id=ou_a></at>')
    expect(read('<at id=ou_a></at> or <at id=ou_a></at>', [sam, lin])).toBe(
      '<at id=ou_a></at> or <at id=ou_a></at>'
    )
    expect(read('<at id=ou_ada></at>', [{ ...sam, openId: 'ou_unknown', name: '' }])).toBe('@Ada')
    expect(read('<at id=all></at> or <at id="ou_b">Kim</at>', [])).toBe('@all or @Kim')
  })
})
