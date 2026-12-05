import { describe, expect, it } from 'vitest'
import { rankNativeChatRoomMembers } from '../../../../../../shared/native-chat/input/native-chat-room-mentions'
import {
  nativeChatChatNameMatches,
  nativeChatNamedChatValue
} from './native-chat-mention-chat-search'

const named = (botId: string, botName: string, id: string, title: string) => ({
  botId,
  botName,
  chat: { id, title }
})

const CHATS = [
  named('support', 'Support', 'c1', 'Routine Jobs (Sonnet)'),
  named('support', 'Support', 'c2', 'Release notes'),
  named('builder', 'Builder', 'c3', 'Nightly routine'),
  named('builder', 'Builder', 'c4', 'Map tiles')
]

const titles = (query: string) =>
  nativeChatChatNameMatches(CHATS, query).map((match) => `${match.botName} › ${match.chat.title}`)

describe('nativeChatChatNameMatches', () => {
  it('finds a chat by the start of its name alone, without its bot', () => {
    expect(titles('Rou')).toEqual(['Support › Routine Jobs (Sonnet)', 'Builder › Nightly routine'])
  })

  it('finds a chat by the start of a later word, after chats that start with the query', () => {
    expect(titles('jobs')).toEqual(['Support › Routine Jobs (Sonnet)'])
    expect(titles('routine')[0]).toBe('Support › Routine Jobs (Sonnet)')
  })

  it('does not match the middle of a word', () => {
    expect(titles('outine')).toEqual([])
  })

  it('does not match a query run together across words', () => {
    expect(titles('rj')).toEqual([])
    expect(titles('r j')).toEqual(['Support › Routine Jobs (Sonnet)'])
  })

  it('bolds the matched run of the chat name', () => {
    const [match] = nativeChatChatNameMatches(CHATS, 'rou')
    expect(match.hits).toEqual([{ start: 0, length: 3 }])
    expect(match.value).toBe(nativeChatNamedChatValue('support', 'c1'))
  })

  it('lists no chat for a bare `@`', () => {
    expect(nativeChatChatNameMatches(CHATS, '')).toEqual([])
    expect(nativeChatChatNameMatches(CHATS, '  ')).toEqual([])
  })

  it('lists at most eight chats', () => {
    const many = Array.from({ length: 20 }, (_, index) =>
      named('support', 'Support', `c${index}`, `Run ${index}`)
    )
    expect(nativeChatChatNameMatches(many, 'run')).toHaveLength(8)
  })

  it('keeps two bots’ chats with the same name apart', () => {
    const twins = [
      named('support', 'Support', 'same', 'Triage'),
      named('builder', 'Builder', 'same', 'Triage')
    ]
    expect(nativeChatChatNameMatches(twins, 'tri').map((match) => match.botId)).toEqual([
      'support',
      'builder'
    ])
  })
})

describe('bot matches', () => {
  it('stay as they were', () => {
    // A path query still finds the bot; a chat name alone finds no bot.
    const bots = [{ name: 'Support' }, { name: 'Builder' }]
    expect(rankNativeChatRoomMembers(bots, 'sup').matches.map((match) => match.name)).toEqual([
      'Support'
    ])
    expect(rankNativeChatRoomMembers(bots, 'rou').matches).toEqual([])
  })
})
