import { describe, expect, it } from 'vitest'
import { formatTelegramRef, parseTelegramRef } from './telegram-ref'

describe('telegram refs', () => {
  it.each([
    ['telegram:777001/5001', { telegramBotId: '777001', chatId: 5001 }],
    ['telegram:777001/5001:42', { telegramBotId: '777001', chatId: 5001, messageId: 42 }],
    [
      'telegram:777001/-1001234567890:topic:7',
      { telegramBotId: '777001', chatId: -1001234567890, threadId: 7 }
    ],
    [
      'telegram:777001/-1001234567890:topic:7:42',
      { telegramBotId: '777001', chatId: -1001234567890, threadId: 7, messageId: 42 }
    ],
    ['telegram:5001', { chatId: 5001 }],
    ['telegram:-1001234567890:42', { chatId: -1001234567890, messageId: 42 }]
  ])('reads and prints %s', (text, ref) => {
    expect(parseTelegramRef(text)).toEqual(ref)
    expect(formatTelegramRef(ref)).toBe(text)
  })

  it.each([
    'telegram:',
    'telegram:@maya',
    'telegram:0',
    'telegram:05001',
    'telegram:777001/',
    'telegram:777001/5001:',
    'telegram:777001/5001:topic:',
    'telegram:777001/5001:1:2',
    'telegram:-777001/5001',
    'telegram:9999999999999999',
    // A conversation's own id, which names no message.
    'telegram:777001:5001:dm',
    'slack:T1:C1:1.0',
    ' telegram:5001',
    'telegram:5001\n'
  ])('refuses %j', (text) => {
    expect(parseTelegramRef(text)).toBeNull()
  })
})
