import { describe, expect, it } from 'vitest'
import type { BotGroupMessage, BotGroupTurn } from '../../../../../shared/bots/groups/bot-group'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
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

  it('skips detached reply rows', () => {
    const messages = [
      post('m1', 1, owner, 'Hello'),
      post('d1', 2, owner, 'Detached', { detached: true })
    ]
    const ownerRows = new Map(messages.map((m) => [m.id, ownerRow(m)]))
    const first = buildBotGroupRailItems(messages, ownerRows)
    expect(first.map((item) => item.id)).toEqual(['m1'])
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

describe('botGroupRailReplyPreview with placed replies', () => {
  it('includes replies the timeline moved out of their post into detached rows, in reply order', async () => {
    const { botGroupRoomTimeline } =
      await import('../../../../../shared/bots/groups/bot-group-room-order')
    const owner = { kind: 'owner' } as const
    const loaded = [
      post('m1', 1, owner, 'Status?', {
        turns: [turn('o1', 'First done'), turn('o2', null), turn('o3', 'Third done')]
      }),
      post('m2', 2, owner, 'Next')
    ]
    const replies = [
      { order: { after: 2, reply: 1 }, turn: turn('o1', 'First done') },
      { order: { after: 2, reply: 2 }, turn: turn('o3', 'Third done') }
    ]
    const timeline = botGroupRoomTimeline(loaded, replies)
    // The timeline took the placed replies off their parent post.
    expect(timeline.find((row) => row.id === 'm1')?.turns.map((t) => t.operationId)).toEqual(['o2'])
    expect(timeline.some((row) => row.detached)).toBe(true)
    expect(botGroupRailReplyPreview(timeline, 'm1')).toBe('')
    expect(botGroupRailReplyPreview(timeline, 'm1', loaded, replies)).toBe('First done Third done')
  })

  it('lists detached replies in the order the transcript shows them, not turn order', async () => {
    const { botGroupRoomTimeline } =
      await import('../../../../../shared/bots/groups/bot-group-room-order')
    const owner = { kind: 'owner' } as const
    // Turn A was opened first, but turn B finished and was posted first.
    const loaded = [
      post('m1', 1, owner, 'Status?', {
        turns: [turn('oA', 'A done'), turn('oB', 'B done')]
      }),
      post('m2', 2, owner, 'Next')
    ]
    const replies = [
      { order: { after: 2, reply: 1 }, turn: turn('oB', 'B done') },
      { order: { after: 2, reply: 2 }, turn: turn('oA', 'A done') }
    ]
    const timeline = botGroupRoomTimeline(loaded, replies)
    const shown = timeline.filter((row) => row.detached).map((row) => row.turns[0]?.reply)
    expect(shown).toEqual(['B done', 'A done'])
    expect(botGroupRailReplyPreview(timeline, 'm1', loaded, replies)).toBe('B done A done')
  })
})

describe('botGroupRailReplyPreview with remote member answers', () => {
  it("includes a remote member's completed answer and skips asks without one", () => {
    const owner = { kind: 'owner' } as const
    const remote = (
      requestId: string,
      reply?: { kind: 'answer'; text: string } | { kind: 'notice' }
    ) =>
      ({
        requestId,
        state: 'sent',
        ...(reply ? { reply } : {})
      }) as unknown as NonNullable<BotGroupMessage['remoteAsks']>[number]
    const messages = [
      post('m1', 1, owner, 'Status?', {
        turns: [turn('o1', 'Local done')],
        remoteAsks: [
          remote('r1', { kind: 'answer', text: 'Remote\ndone' }),
          remote('r2', { kind: 'notice' }),
          remote('r3')
        ]
      }),
      post('m2', 2, owner, 'Remote only?', {
        remoteAsks: [remote('r4', { kind: 'answer', text: 'Only remote' })]
      })
    ]
    expect(botGroupRailReplyPreview(messages, 'm1')).toBe('Local done Remote done')
    expect(botGroupRailReplyPreview(messages, 'm2')).toBe('Only remote')
  })
})
