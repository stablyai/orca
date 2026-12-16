import { describe, expect, it, vi } from 'vitest'
import {
  formatLarkNativeMentions,
  LARK_MENTION_TEXT_MAX_BYTES,
  prepareMentionTextDelivery
} from './lark-mentions'
import { LarkChatActorCache } from './lark-mention-delivery'
import type { LarkChatActor, LarkRestClient } from './lark-rest-client'

const ACTORS: LarkChatActor[] = [
  { openId: 'ou_bot_scout', name: 'Scout', isBot: true, appId: 'cli_a1b2c3d4e5f60001' },
  { openId: 'ou_bot_pip', name: 'Pip', isBot: true, appId: 'cli_a1b2c3d4e5f60002' },
  { openId: 'ou_bot_pip_pro', name: 'Pip Pro', isBot: true, appId: 'cli_a1b2c3d4e5f60003' },
  { openId: 'ou_user_sam', name: 'Sam', isBot: false },
  { openId: 'ou_user_cjk', name: '小明', isBot: false },
  { openId: 'ou_user_xml', name: 'R&D <Ops> "Lead"', isBot: false }
]

describe('formatLarkNativeMentions', () => {
  it('resolves longest-first, handles case-insensitive ASCII and CJK without spaces, and excludes self', () => {
    const res = formatLarkNativeMentions(
      '请@Pip Pro和@pip以及@小明帮我看下，不要提@Scout',
      ACTORS,
      { selfOpenId: 'ou_bot_scout', selfAppId: 'cli_a1b2c3d4e5f60001' }
    )
    expect(res.hasMentions).toBe(true)
    expect(res.mentionedOpenIds).toEqual(['ou_bot_pip_pro', 'ou_bot_pip', 'ou_user_cjk'])
    expect(res.text).toBe(
      '请<at user_id="ou_bot_pip_pro">Pip Pro</at>和<at user_id="ou_bot_pip">Pip</at>以及<at user_id="ou_user_cjk">小明</at>帮我看下，不要提@Scout'
    )
  })

  it('skips code blocks, inline code, emails, word-prefix collisions, and existing <at> tags', () => {
    const input = [
      'Email foo@Pip.com and @Samantha should stay plain.',
      'Inline `@Pip` and ``@Sam`` stay plain.',
      '```ts',
      '// @Pip do not trigger inside fenced code',
      '```',
      '~~~',
      '@Sam inside tilde fence',
      '~~~',
      'Existing <at user_id="ou_bot_pip">Pip</at> stays untouched.',
      'Real ping: @Sam.'
    ].join('\n')
    const res = formatLarkNativeMentions(input, ACTORS, { selfOpenId: 'ou_bot_scout' })
    expect(res.hasMentions).toBe(true)
    expect(res.mentionedOpenIds).toEqual(['ou_user_sam'])
    expect(res.text).toContain('Email foo@Pip.com and @Samantha should stay plain.')
    expect(res.text).toContain('Inline `@Pip` and ``@Sam`` stay plain.')
    expect(res.text).toContain('// @Pip do not trigger inside fenced code')
    expect(res.text).toContain('@Sam inside tilde fence')
    expect(res.text).toContain('Existing <at user_id="ou_bot_pip">Pip</at> stays untouched.')
    expect(res.text).toContain('Real ping: <at user_id="ou_user_sam">Sam</at>.')
  })

  it('refuses ambiguous display names and escapes XML characters in tag attributes and body', () => {
    const actors: LarkChatActor[] = [
      ...ACTORS,
      { openId: 'ou_dup_1', name: 'Alex', isBot: false },
      { openId: 'ou_dup_2', name: 'alex', isBot: true }
    ]
    const ambiguous = formatLarkNativeMentions('Hey @Alex please check', actors)
    expect(ambiguous).toEqual({
      text: 'Hey @Alex please check',
      hasMentions: false,
      mentionedOpenIds: []
    })

    const escaped = formatLarkNativeMentions('Ping @R&D <Ops> "Lead" now', actors)
    expect(escaped.hasMentions).toBe(true)
    expect(escaped.text).toBe(
      'Ping <at user_id="ou_user_xml">R&amp;D &lt;Ops&gt; &quot;Lead&quot;</at> now'
    )
  })
})

describe('prepareMentionTextDelivery', () => {
  it('preserves trailing <at> tags intact when truncating oversized replies to reply.md', () => {
    const body = 'x'.repeat(LARK_MENTION_TEXT_MAX_BYTES + 2048)
    const formatted = `${body}\n\n<at user_id="ou_bot_pip">Pip</at>`
    const delivery = prepareMentionTextDelivery({
      originalMarkdown: `${body}\n\n@Pip`,
      formattedText: formatted
    })
    expect(delivery.mode).toBe('file_upload')
    if (delivery.mode === 'file_upload') {
      expect(delivery.previewText).toContain('<at user_id="ou_bot_pip">Pip</at>')
      expect(
        Buffer.byteLength(JSON.stringify({ text: delivery.previewText }), 'utf-8')
      ).toBeLessThanOrEqual(LARK_MENTION_TEXT_MAX_BYTES)
      expect(delivery.fileName).toBe('reply.md')
    }
  })
})

describe('LarkChatActorCache', () => {
  it('caches within TTL, retries after failure, and evicts on clearApp', async () => {
    let nowMs = 1_000
    const cache = new LarkChatActorCache({ now: () => nowMs, ttlMs: 10_000 })
    const listChatMembersWithBots = vi
      .fn()
      .mockRejectedValueOnce(new Error('temporary_outage'))
      .mockResolvedValue({
        items: [{ openId: 'ou_bot_pip', name: 'Pip', isBot: true }],
        hasMore: false
      })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cache only invokes listChatMembersWithBots.
    const client = { listChatMembersWithBots } as unknown as LarkRestClient

    expect(await cache.get(client, 'app_1', 'oc_1')).toEqual([])
    expect(await cache.get(client, 'app_1', 'oc_1')).toEqual([
      { openId: 'ou_bot_pip', name: 'Pip', isBot: true }
    ])
    expect(listChatMembersWithBots).toHaveBeenCalledTimes(2)

    // Cache hit within TTL.
    await cache.get(client, 'app_1', 'oc_1')
    expect(listChatMembersWithBots).toHaveBeenCalledTimes(2)

    // clearApp forces a fresh fetch.
    cache.clearApp('app_1')
    await cache.get(client, 'app_1', 'oc_1')
    expect(listChatMembersWithBots).toHaveBeenCalledTimes(3)

    // TTL expiry forces a fresh fetch.
    nowMs += 10_001
    await cache.get(client, 'app_1', 'oc_1')
    expect(listChatMembersWithBots).toHaveBeenCalledTimes(4)
  })
})
