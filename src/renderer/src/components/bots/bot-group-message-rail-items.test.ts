import { describe, expect, it } from 'vitest'
import type { BotGroupMessage, BotGroupTurn } from '../../../../shared/bots/bot-group'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { botGroupRailReplyPreview, buildBotGroupRailItems } from './bot-group-message-rail-items'

type TimelineMessage = BotGroupMessage & { detached?: true }

function post(
  id: string,
  sequence: number,
  author: BotGroupMessage['author'],
  text: string,
  extra: Partial<TimelineMessage> = {}
): TimelineMessage {
  return {
    id,
    groupId: 'g',
    sequence,
    author,
    text,
    createdAt: sequence * 1000,
    turns: [],
    ...extra
  }
}

function turn(operationId: string, reply: string | null): BotGroupTurn {
  return {
    operationId,
    botId: 'b1',
    botName: 'Bot',
    avatar: null,
    agent: 'claude',
    sessionId: 's1',
    frozenItems: [],
    reply
  }
}

function ownerRow(message: TimelineMessage): NativeChatMessage {
  return {
    id: message.id,
    role: 'user',
    blocks: message.text ? [{ type: 'text', text: message.text }] : [],
    timestamp: message.createdAt,
    source: 'transcript'
  }
}

describe('buildBotGroupRailItems', () => {
  const owner = { kind: 'owner' } as const
  const bot = { kind: 'bot', id: 'b1', name: 'Bot' } as const

  it('lists one tick per owner post, including posts without an @mention, in transcript order', () => {
    const messages = [
      post('m1', 1, owner, 'Plan the release'),
      post('m2', 2, bot, 'On it'),
      post('m3', 3, owner, '@Bot check the build'),
      post('m4', 4, owner, 'Thanks everyone')
    ]
    const ownerRows = new Map(
      messages.filter((m) => m.author.kind === 'owner').map((m) => [m.id, ownerRow(m)])
    )
    const items = buildBotGroupRailItems(messages, ownerRows)
    expect(items.map((item) => [item.id, item.slotIndex, item.text])).toEqual([
      ['m1', 0, 'Plan the release'],
      ['m3', 2, '@Bot check the build'],
      ['m4', 3, 'Thanks everyone']
    ])
  })

  it('skips detached reply rows and keeps item identity when nothing changed', () => {
    const messages = [
      post('m1', 1, owner, 'Hello'),
      post('d1', 2, owner, 'Detached', { detached: true })
    ]
    const ownerRows = new Map(messages.map((m) => [m.id, ownerRow(m)]))
    const first = buildBotGroupRailItems(messages, ownerRows)
    expect(first.map((item) => item.id)).toEqual(['m1'])
    expect(buildBotGroupRailItems([...messages], ownerRows, first)).toBe(first)
  })

  it('previews the bots replies under a post as one line', () => {
    const messages = [
      post('m1', 1, owner, 'Status?', {
        turns: [turn('o1', 'All  green'), turn('o2', null), turn('o3', 'Done\nhere')]
      })
    ]
    expect(botGroupRailReplyPreview(messages, 'm1')).toBe('All green Done here')
    expect(botGroupRailReplyPreview(messages, 'missing')).toBe('')
  })
})
