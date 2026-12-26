import { describe, expect, it } from 'vitest'
import { isBotAddressed } from './telegram-addressing'

const message = (text: string) => ({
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
