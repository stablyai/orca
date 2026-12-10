import { describe, expect, it } from 'vitest'
import { isBotAddressed } from './telegram-addressing'

describe('isBotAddressed', () => {
  it('matches the whole username, not a longer one that starts with it', () => {
    const message = (text: string) => ({
      message_id: 1,
      date: 1_700_000_000,
      chat: { id: -100500, type: 'supergroup' as const },
      text
    })
    expect(isBotAddressed(message('hi @scout_bot_backup'), '100001001', 'scout_bot')).toBe(false)
    expect(isBotAddressed(message('hi @Scout_Bot, status?'), '100001001', 'scout_bot')).toBe(true)
  })
})
