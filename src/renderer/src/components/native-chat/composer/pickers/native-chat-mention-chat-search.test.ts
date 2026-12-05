import { describe, expect, it } from 'vitest'
import { rankNativeChatRoomMembers } from '../../../../../../shared/native-chat/input/native-chat-room-mentions'
import {
  nativeChatChatNameMatches,
  nativeChatMentionKeepsQuery,
  nativeChatTypesMention,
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

describe('nativeChatMentionKeepsQuery', () => {
  const keeps = (query: string, chats = CHATS) =>
    nativeChatMentionKeepsQuery([{ name: 'Support' }, { name: 'Builder' }], chats, query)

  it('keeps a bot name query open as before', () => {
    expect(keeps('sup ')).toBe(true)
  })

  it('keeps a query with a space open while a chat name matches it', () => {
    expect(keeps('routine j')).toBe(true)
    expect(keeps('r j')).toBe(true)
    expect(keeps('routine ')).toBe(true)
  })

  it('closes a run-together query, as the chat rows do', () => {
    expect(keeps('rj ')).toBe(false)
  })

  it('closes after a finished bot or chat name and a space', () => {
    const triage = [...CHATS, named('support', 'Support', 'c5', 'Support triage')]
    expect(keeps('Support ', triage)).toBe(false)
    expect(keeps('Map tiles ')).toBe(false)
    expect(keeps('support tri', triage)).toBe(true)
  })

  it('folds a finished name as bot names do (final and medial sigma)', () => {
    const greek = [named('os', 'ΟΣ', 'g1', 'ΟΣΚΑΡ triage')]
    const keepsGreek = (query: string) =>
      nativeChatMentionKeepsQuery([{ name: 'ΟΣ' }], greek, query)
    expect(keepsGreek('οσ ')).toBe(false)
    expect(keepsGreek('ος ')).toBe(false)
    expect(keepsGreek('ο ')).toBe(true)
  })
})

describe('nativeChatTypesMention', () => {
  const at = (draft: string) => nativeChatTypesMention(draft, draft.length)

  it('sees an `@` word with spaces before any name matches it', () => {
    expect(at('ask @routine j')).toBe(true)
    expect(at('@rou')).toBe(true)
  })

  it('ignores an e-mail address, a bare `@`, an earlier line, and a long run of text', () => {
    expect(at('mail a@b.c')).toBe(false)
    expect(at('ask @')).toBe(false)
    expect(at('@routine\nnext line')).toBe(false)
    expect(at(`@${'x'.repeat(80)}`)).toBe(false)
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
