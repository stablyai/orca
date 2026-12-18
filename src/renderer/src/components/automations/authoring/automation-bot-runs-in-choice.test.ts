import { describe, expect, it } from 'vitest'
import type { AutomationBotTarget } from '../../../../../shared/automations/automation-definition'
import type { BotChatRow } from '../../../../../shared/bots/bot-chat-row'
import {
  botRunsInChats,
  botRunsInChoice,
  savedBotChatState,
  withBotRunsInChoice
} from './automation-bot-runs-in-choice'

const row = (id: string, rest: Partial<BotChatRow> = {}): BotChatRow => ({
  id,
  title: `Chat ${id}`,
  lastActivityAt: 1,
  lastAsked: null,
  lastSaid: null,
  home: false,
  self: false,
  closed: false,
  ...rest
})

const ROWS = [
  row('home', { home: true }),
  row('side-1'),
  row('side-2', { title: null }),
  row('ended', { closed: true, reason: 'ended' }),
  row('elsewhere', { closed: true, reason: 'other-host' }),
  row('bot-group-member-1')
]

const SAVED: AutomationBotTarget = {
  botId: 'bot-1',
  runsIn: 'chat',
  chat: { sessionId: 'side-1', title: 'Saved title', homeIfGone: true },
  resultsTo: 'chat'
}

describe('Runs in choices', () => {
  it('offers only open side chats, never a Home Chat, a closed chat or a group seat', () => {
    expect(botRunsInChats(ROWS).map((chat) => chat.id)).toEqual(['side-1', 'side-2'])
  })

  it('round-trips every offered value, keeping the saved chat as the host set it', () => {
    const own: AutomationBotTarget = {
      botId: 'bot-1',
      runsIn: 'new',
      resultsTo: 'chat',
      agentSetup: { agent: 'codex' }
    }
    const choices = ['new', 'chat', ...botRunsInChats(ROWS).map((chat) => `chat:${chat.id}`)]
    for (const choice of choices) {
      expect(botRunsInChoice(withBotRunsInChoice(own, choice, ROWS))).toBe(choice)
    }
    expect(withBotRunsInChoice(SAVED, 'chat:side-1', ROWS)).toEqual(SAVED)
    // Leaving the saved chat and coming back in one edit keeps what the host set on it.
    const away = withBotRunsInChoice(SAVED, 'chat:side-2', ROWS, SAVED.chat)
    expect(withBotRunsInChoice(away, 'chat:side-1', ROWS, SAVED.chat)).toEqual(SAVED)
    expect(withBotRunsInChoice(own, 'chat:side-2', ROWS)).toEqual({
      botId: 'bot-1',
      runsIn: 'chat',
      chat: { sessionId: 'side-2' },
      resultsTo: 'chat'
    })
    // Only a new conversation keeps its own agent; leaving a chat drops it.
    expect(withBotRunsInChoice(own, 'new', ROWS).agentSetup).toEqual({ agent: 'codex' })
    expect(withBotRunsInChoice(SAVED, 'new', ROWS)).toEqual({
      botId: 'bot-1',
      runsIn: 'new',
      resultsTo: 'chat'
    })
    expect(withBotRunsInChoice(SAVED, 'chat', ROWS).chat).toBeUndefined()
  })

  it('tells a deleted or closed saved chat from one not read yet', () => {
    const chat = (sessionId: string) => ({ sessionId })
    expect(savedBotChatState(chat('side-1'), ROWS)).toBe('open')
    expect(savedBotChatState(chat('ended'), ROWS)).toBe('closed')
    // Run on another host or not checkable now: the next run may still reach it.
    expect(savedBotChatState(chat('elsewhere'), ROWS)).toBe('unknown')
    expect(savedBotChatState(chat('deleted'), ROWS)).toBe('gone')
    expect(savedBotChatState(chat('deleted'), null)).toBe('unknown')
    // An empty list is also what a host whose chat store can't open answers.
    expect(savedBotChatState(chat('deleted'), [])).toBe('unknown')
    // A group room seat is never in the bot's chat list.
    expect(savedBotChatState(chat('bot-group-member-2'), ROWS)).toBe('unknown')
  })
})
