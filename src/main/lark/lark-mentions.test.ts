import { describe, expect, it, vi } from 'vitest'
import { LarkQuotaPausedError } from './lark-http-transport'
import {
  formatLarkNativeMentions,
  LARK_MENTION_TEXT_MAX_BYTES,
  prepareMentionTextDelivery
} from './lark-mentions'
import { LarkChatActorCache, tryDeliverLarkGroupMentions } from './lark-mention-delivery'
import type { LarkChatActor, LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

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

  it('skips code blocks, blockquoted fences, inline code, URLs, emails, word-prefix collisions, and existing <at> tags', () => {
    const input = [
      'Email foo@Pip.com and @Samantha should stay plain.',
      'See [docs](https://example.test/@Pip) and https://example.test/@Sam/path.',
      'Inline `@Pip` and ``@Sam`` stay plain.',
      '```ts',
      '// @Pip do not trigger inside fenced code',
      '```',
      '> ~~~',
      '> @Pip inside blockquoted fence',
      '> ~~~',
      'Existing <at user_id="ou_bot_pip">Pip</at> stays untouched.',
      'Real ping: @Sam.'
    ].join('\n')
    const res = formatLarkNativeMentions(input, ACTORS, { selfOpenId: 'ou_bot_scout' })
    expect(res.hasMentions).toBe(true)
    expect(res.mentionedOpenIds).toEqual(['ou_user_sam'])
    expect(res.text).toContain('Email foo@Pip.com and @Samantha should stay plain.')
    expect(res.text).toContain(
      'See [docs](https://example.test/@Pip) and https://example.test/@Sam/path.'
    )
    expect(res.text).toContain('Inline `@Pip` and ``@Sam`` stay plain.')
    expect(res.text).toContain('// @Pip do not trigger inside fenced code')
    expect(res.text).toContain('> @Pip inside blockquoted fence')
    expect(res.text).toContain('Existing <at user_id="ou_bot_pip">Pip</at> stays untouched.')
    expect(res.text).toContain('Real ping: <at user_id="ou_user_sam">Sam</at>.')
  })

  it('refuses ambiguous display names, blocks shorter-prefix fallback, handles Unicode case-folding offsets, and escapes XML', () => {
    const actors: LarkChatActor[] = [
      ...ACTORS,
      { openId: 'ou_dup_1', name: 'Sam Lee', isBot: false },
      { openId: 'ou_dup_2', name: 'sam lee', isBot: true }
    ]
    // Ambiguous @Sam Lee must not fall back to matching shorter @Sam, while standalone @Sam still resolves.
    const prefixCheck = formatLarkNativeMentions('Check @Sam Lee and @Sam please', actors)
    expect(prefixCheck.hasMentions).toBe(true)
    expect(prefixCheck.mentionedOpenIds).toEqual(['ou_user_sam'])
    expect(prefixCheck.text).toBe('Check @Sam Lee and <at user_id="ou_user_sam">Sam</at> please')

    // Turkish dotted İ expands length under toLowerCase(); matching must stay aligned to original offsets.
    const unicodeOffset = formatLarkNativeMentions('İ @Pip check this', actors)
    expect(unicodeOffset.hasMentions).toBe(true)
    expect(unicodeOffset.text).toBe('İ <at user_id="ou_bot_pip">Pip</at> check this')

    const escaped = formatLarkNativeMentions('Ping @R&D <Ops> "Lead" now', actors)
    expect(escaped.hasMentions).toBe(true)
    expect(escaped.text).toBe(
      'Ping <at user_id="ou_user_xml">R&amp;D &lt;Ops&gt; &quot;Lead&quot;</at> now'
    )
  })
})

describe('prepareMentionTextDelivery', () => {
  it('preserves trailing validated <at> tags intact and splits overflowing tag sets within 24 KB', () => {
    const body = 'x'.repeat(LARK_MENTION_TEXT_MAX_BYTES + 2048)
    const validatedTag = '<at user_id="ou_bot_pip">Pip</at>'
    const unvalidatedTag = '<at user_id="ou_bot_scout">Scout</at>'
    const formatted = `${body}\n\n${validatedTag} ${unvalidatedTag}`
    const delivery = prepareMentionTextDelivery({
      originalMarkdown: `${body}\n\n@Pip`,
      formattedText: formatted,
      resolvedTags: [validatedTag]
    })
    expect(delivery.mode).toBe('file_upload')
    if (delivery.mode === 'file_upload') {
      expect(delivery.previewTexts).toHaveLength(1)
      expect(delivery.previewTexts[0]).toContain(validatedTag)
      expect(delivery.previewTexts[0]).not.toContain(unvalidatedTag)
      expect(
        Buffer.byteLength(JSON.stringify({ text: delivery.previewTexts[0] }), 'utf-8')
      ).toBeLessThanOrEqual(LARK_MENTION_TEXT_MAX_BYTES)
      expect(delivery.fileName).toBe('reply.md')
    }

    // Overflowing tag set (>24 KB of tags alone) splits into bounded chunks without losing tags.
    const manyTags = Array.from(
      { length: 320 },
      (_, idx) =>
        `<at user_id="ou_member_${String(idx).padStart(20, '0')}">Member_${'a'.repeat(30)}_${idx}</at>`
    )
    const huge = prepareMentionTextDelivery({
      originalMarkdown: 'huge',
      formattedText: `${manyTags.join(' ')}\n\nbody`,
      resolvedTags: manyTags
    })
    expect(huge.mode).toBe('file_upload')
    if (huge.mode === 'file_upload') {
      expect(huge.previewTexts.length).toBeGreaterThan(2)
      for (const chunk of huge.previewTexts) {
        expect(Buffer.byteLength(JSON.stringify({ text: chunk }), 'utf-8')).toBeLessThanOrEqual(
          LARK_MENTION_TEXT_MAX_BYTES
        )
      }
      const joined = huge.previewTexts.join(' ')
      expect(joined).toContain(manyTags[0]!)
      expect(joined).toContain(manyTags.at(-1)!)
    }
  })
})

describe('LarkChatActorCache', () => {
  it('caches within TTL, skips truncated/capped rosters, retries after failure, and evicts on clearApp', async () => {
    let nowMs = 1_000
    const cache = new LarkChatActorCache({ now: () => nowMs, ttlMs: 10_000 })
    const listChatMembersWithBots = vi
      .fn()
      .mockRejectedValueOnce(new Error('temporary_outage'))
      .mockResolvedValueOnce({
        items: [{ openId: 'ou_bot_pip', name: 'Pip', isBot: true }],
        hasMore: false,
        truncated: true
      })
      .mockResolvedValue({
        items: [{ openId: 'ou_bot_pip', name: 'Pip', isBot: true }],
        hasMore: false
      })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cache only invokes listChatMembersWithBots.
    const client = { listChatMembersWithBots } as unknown as LarkRestClient

    expect(await cache.get(client, 'app_1', 'oc_1')).toEqual([])
    expect(await cache.get(client, 'app_1', 'oc_1')).toEqual([])
    cache.clearApp('app_1')
    expect(await cache.get(client, 'app_1', 'oc_1')).toEqual([
      { openId: 'ou_bot_pip', name: 'Pip', isBot: true }
    ])
    expect(listChatMembersWithBots).toHaveBeenCalledTimes(3)

    // Cache hit within TTL.
    await cache.get(client, 'app_1', 'oc_1')
    expect(listChatMembersWithBots).toHaveBeenCalledTimes(3)

    // clearApp forces a fresh fetch.
    cache.clearApp('app_1')
    await cache.get(client, 'app_1', 'oc_1')
    expect(listChatMembersWithBots).toHaveBeenCalledTimes(4)

    // TTL expiry forces a fresh fetch.
    nowMs += 10_001
    await cache.get(client, 'app_1', 'oc_1')
    expect(listChatMembersWithBots).toHaveBeenCalledTimes(5)
  })

  it('rethrows quota errors without caching and distinguishes folded vs legacy patched status cards', async () => {
    const cache = new LarkChatActorCache()
    const listChatMembersWithBots = vi
      .fn()
      .mockRejectedValueOnce(new LarkQuotaPausedError(1_700_000_060_000))
      .mockResolvedValueOnce({
        items: [{ openId: 'ou_bot_pip', name: 'Pip', isBot: true }],
        hasMore: false
      })
    const replyMessage = vi.fn().mockResolvedValue({ messageId: 'om_sent_1' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only methods used here.
    const client = { listChatMembersWithBots, replyMessage } as unknown as LarkRestClient

    await expect(cache.get(client, 'app_1', 'oc_1')).rejects.toBeInstanceOf(LarkQuotaPausedError)
    expect(await cache.get(client, 'app_1', 'oc_1')).toEqual([
      { openId: 'ou_bot_pip', name: 'Pip', isBot: true }
    ])

    const stateStore = new LarkStateStore(':memory:')
    try {
      const target = {
        appId: 'app_1',
        botName: 'Scout',
        chatId: 'oc_1',
        replyToMessageId: 'om_root',
        isGroup: true
      }
      const resolveGroupMentions = vi.fn().mockResolvedValue({
        text: '<at user_id="ou_bot_pip">Pip</at> hi',
        hasMentions: true,
        resolvedTags: ['<at user_id="ou_bot_pip">Pip</at>']
      })

      // Unconfirmed legacy in-place answer PATCH (!patchFolded) blocks duplicate mention delivery.
      stateStore.upsertPendingStatusCard({
        appId: 'app_1',
        externalId: 'app_1:omt_1',
        messageId: 'om_card_1',
        deliveryIds: ['d_1'],
        createdAt: 1_000,
        patchedAnswerDeliveryId: 'd_1',
        patchConfirmed: false
      })
      expect(
        await tryDeliverLarkGroupMentions({
          client,
          target,
          markdown: '@Pip hi',
          replyInThreadDisabled: new Set(),
          resolveGroupMentions,
          uuid: 'd_1',
          stateStore,
          externalId: 'app_1:omt_1'
        })
      ).toBe(false)
      expect(replyMessage).not.toHaveBeenCalled()

      // Folded status card (patchFolded: true) still delivers the new mention message.
      stateStore.upsertPendingStatusCard({
        appId: 'app_1',
        externalId: 'app_1:omt_1',
        messageId: 'om_card_1',
        deliveryIds: ['d_1'],
        createdAt: 1_000,
        patchedAnswerDeliveryId: 'd_1',
        patchConfirmed: true,
        patchFolded: true
      })
      expect(
        await tryDeliverLarkGroupMentions({
          client,
          target,
          markdown: '@Pip hi',
          replyInThreadDisabled: new Set(),
          resolveGroupMentions,
          uuid: 'd_1',
          stateStore,
          externalId: 'app_1:omt_1'
        })
      ).toBe(true)
      expect(replyMessage).toHaveBeenCalledTimes(1)
    } finally {
      stateStore.close()
    }
  })
})
