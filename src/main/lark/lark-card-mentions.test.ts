import { describe, expect, it, vi } from 'vitest'
import { resolveLarkCardMentions } from './lark-action-refs'
import { formatLarkListedMessage } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'
import { readLarkTopicHistory } from './lark-topic-history'

describe('Lark interactive card mention resolution', () => {
  it('resolves @all and inline fallback names when names map is omitted or empty', () => {
    const text = 'Ping <at id=all></at>, <at user_id="ou_1">Alice</at>, and <at id=ou_2></at>'
    expect(resolveLarkCardMentions(text)).toBe('Ping @all, @Alice, and <at id=ou_2></at>')
    expect(resolveLarkCardMentions(text, new Map())).toBe(
      'Ping @all, @Alice, and <at id=ou_2></at>'
    )
  })

  it('resolves @all and inline names in formatLarkListedMessage without mentionNames', () => {
    const card = JSON.stringify({
      schema: '2.0',
      body: {
        elements: [
          { tag: 'markdown', content: 'Heads up <at id=all></at> and <at id="ou_1">Alice</at>' }
        ]
      }
    })
    expect(formatLarkListedMessage({ msgType: 'interactive', bodyContent: card })).toBe(
      'Heads up @all and @Alice'
    )
  })

  it('resolves interactive card open_id mentions in topic history using resolved topic names', async () => {
    const cardBody = JSON.stringify({
      schema: '2.0',
      body: {
        elements: [
          {
            tag: 'markdown',
            content: 'Handing off to <at id=ou_member_sam></at> and <at id=all></at>'
          }
        ]
      }
    })
    const client = {
      listMessages: vi.fn().mockResolvedValue({
        items: [
          {
            messageId: 'om_card_1',
            msgType: 'interactive',
            senderId: 'cli_other',
            senderType: 'app',
            createTime: '1700000002000',
            bodyContent: cardBody
          }
        ],
        hasMore: false
      }),
      listChatMembers: vi.fn().mockResolvedValue({ items: [], hasMore: false })
    } as unknown as LarkRestClient
    const routed = {
      app: {
        appId: 'cli_scout',
        ownerOpenId: 'ou_owner_ada',
        ownerName: 'Ada',
        botOpenId: 'ou_bot_scout'
      },
      bot: {
        members: [{ source: 'lark', workspaceId: 'cli_scout', id: 'ou_member_sam', name: 'Sam' }]
      },
      event: {
        messageId: 'om_trigger',
        chatId: 'oc_grp',
        threadId: 'omt_1',
        rootId: 'om_card_1',
        createTime: '1700000008000',
        senderOpenId: 'ou_owner_ada',
        mentions: []
      }
    } as unknown as LarkRoutedMessage
    const stateStore = {
      listSeenPeople: () => []
    } as unknown as LarkStateStore

    const res = await readLarkTopicHistory({ client, routed, stateStore })
    expect(res.status).toBe('ok')
    if (res.status === 'ok') {
      expect(res.items).toEqual([{ kind: 'bot', text: 'Handing off to @Sam and @all' }])
      expect(res.baseTexts).toEqual(['Handing off to @Sam and @all'])
    }
  })
})
