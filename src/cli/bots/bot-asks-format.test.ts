import { describe, expect, it } from 'vitest'
import { formatBotAsks } from './bot-asks-format'

describe('formatBotAsks', () => {
  it('prints one terse line per ask', () => {
    const now = 3 * 60 * 60_000
    expect(
      formatBotAsks(
        {
          bot: 'ranger',
          asks: [
            { chatId: 'c1', state: 'answered-not-delivered', question: 'Keep\nthe fade?', at: now },
            { chatId: 'c2', state: 'cancelled:turnEnded', question: 'Ship it?', at: 60_000 }
          ]
        },
        now
      )
    ).toBe(
      [
        'answered-not-delivered  chat:c1  0m ago  "Keep the fade?"',
        'cancelled:turnEnded  chat:c2  3h ago  "Ship it?"'
      ].join('\n')
    )
    expect(formatBotAsks({ bot: 'ranger', asks: [] })).toBe('No asks.')
  })
})
