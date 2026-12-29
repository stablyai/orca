import { describe, expect, it } from 'vitest'
import {
  addressesOther,
  hasWordsOfItsOwn,
  isBotAddressed,
  stripMention
} from './telegram-addressing'

const message = (text?: string) => ({
  message_id: 1,
  date: 1_700_000_000,
  chat: { id: -100500, type: 'supergroup' as const },
  text
})
const addressed = (text: string) => isBotAddressed(message(text), '100001001', 'scout_bot')

describe('isBotAddressed', () => {
  it('treats a username in a code block as content, not an address', () => {
    const msg = {
      ...message('@scout_bot'),
      entities: [{ type: 'pre', offset: 0, length: 10 }]
    }
    expect(isBotAddressed(msg, '100001001', 'scout_bot')).toBe(false)
    expect(hasWordsOfItsOwn(msg, { telegramBotId: '100001001', botUsername: 'scout_bot' })).toBe(
      true
    )
  })

  it('skips inline commands in a caption and still finds a later plain mention', () => {
    const msg = {
      ...message(),
      caption: '📚 /ask@scout_bot',
      caption_entities: [{ type: 'code', offset: 3, length: 14 }]
    }
    expect(isBotAddressed(msg, '100001001', 'scout_bot')).toBe(false)
    expect(
      isBotAddressed({ ...msg, caption: '📚 /ask@scout_bot @Scout_Bot' }, '100001001', 'scout_bot')
    ).toBe(true)
  })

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

  it('ignores leading usernames in code, including the first non-empty album caption', () => {
    const text = '@other_bot @scout_bot'
    expect(other(text)).toBe(true)
    expect(other(text, 'pre')).toBe(false)
    expect(other(text, 'code')).toBe(false)

    const item = {
      ...message(),
      message_id: 2,
      caption: `  ${text}`,
      caption_entities: [{ type: 'pre', offset: 2, length: text.length }]
    }
    const album = [{ ...message(), caption: ' ' }, item]
    expect(addressesOther({ ...message(), caption: text, album }, '100001001', 'scout_bot')).toBe(
      false
    )
  })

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
