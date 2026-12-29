import { describe, expect, it } from 'vitest'
import {
  addressesOther,
  isBotAddressed,
  stripMention,
  telegramDmOfTopic
} from './telegram-addressing'

const message = (text?: string) => ({
  message_id: 1,
  date: 1_700_000_000,
  chat: { id: -100500, type: 'supergroup' as const },
  text
})
const addressed = (text: string) => isBotAddressed(message(text), '100001001', 'scout_bot')

describe('isBotAddressed', () => {
  it('matches the whole username, not a longer one that starts with it', () => {
    expect(addressed('hi @scout_bot_backup')).toBe(false)
    expect(addressed('hi @Scout_Bot, status?')).toBe(true)
  })

  it('does not treat emails or identifiers containing @username as mentions', () => {
    expect(addressed('email support@scout_bot.com')).toBe(false)
    expect(addressed('ping alice@scout_bot')).toBe(false)
    expect(addressed('clone git@scout_bot:org/repo')).toBe(false)
    expect(addressed('see https://example.com/ask@scout_bot')).toBe(false)
    expect(addressed('see https://mastodon.social/@scout_bot')).toBe(false)
  })

  it('still matches punctuation-wrapped mentions and plain-text bot commands', () => {
    expect(addressed('(@scout_bot) check this')).toBe(true)
    expect(addressed('/ask@scout_bot status')).toBe(true)
    expect(addressed('run /ask@scout_bot now')).toBe(true)
    expect(addressed('/ask@scout_bot_backup')).toBe(false)
  })
})

describe('stripMention', () => {
  it('removes punctuation-wrapped mentions that address the bot', () => {
    expect(stripMention('(@scout_bot) check this', 'scout_bot')).toBe('() check this')
  })

  it('keeps the bot name inside a link', () => {
    expect(stripMention('@scout_bot see https://e.com/?q=@scout_bot', 'scout_bot')).toBe(
      'see https://e.com/?q=@scout_bot'
    )
  })
})

describe('addressesOther', () => {
  const other = (text: string, type?: string) =>
    addressesOther(
      { ...message(text), entities: type ? [{ type, offset: 0, length: text.length }] : undefined },
      '100001001',
      'scout_bot'
    )

  it('only treats a leading command with a different bot username as addressed elsewhere', () => {
    expect(other('/help@other_bot', 'bot_command')).toBe(true)
    expect(other('/help@other_bot')).toBe(true)
    expect(other('/help@Scout_Bot', 'bot_command')).toBe(false)
    expect(other('/help@Scout_Bot')).toBe(false)
    expect(other('/help', 'bot_command')).toBe(false)
    expect(other('/help')).toBe(false)
    expect(other('try /help@other_bot')).toBe(false)
  })

  it('does not mistake paths or formatted code for commands', () => {
    expect(other('/icon@2x.png')).toBe(false)
    expect(other('/user@host:/dir')).toBe(false)
    expect(other('/user@host')).toBe(false)
    expect(other('/icon@other_bot.png')).toBe(false)
    expect(other('/help@other_bot', 'code')).toBe(false)
    expect(other('/help@other_bot', 'pre')).toBe(false)
  })

  it('recognizes a command after leading whitespace in a caption', () => {
    const msg = {
      ...message(),
      caption: '  /help@other_bot, details',
      caption_entities: [{ type: 'bot_command', offset: 2, length: 15 }]
    }
    expect(addressesOther(msg, '100001001', 'scout_bot')).toBe(true)
  })
})

// Decides which chat a waiting post goes to: a group's posts must never reach one of its topics.
it('names the private chat of a topic, and never a group', () => {
  expect(telegramDmOfTopic('telegram:1001:42:topic:7')).toBe('telegram:1001:42:dm')
  expect(telegramDmOfTopic('telegram:1001:-10042:topic:7')).toBeNull()
  expect(telegramDmOfTopic('telegram:1001:-10042:chain:7:9')).toBeNull()
  expect(telegramDmOfTopic('telegram:1001:42:dm')).toBeNull()
})
