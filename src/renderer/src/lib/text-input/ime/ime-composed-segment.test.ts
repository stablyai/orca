import { expect, it } from 'vitest'
import { textLeftAfterImeClear } from './ime-composed-segment'

const SENT = '/plan 明天'

// Each case either lost typed text or put sent text into the next message.
it.each([
  [
    'text typed before the composition',
    '/plan 明天下午',
    10,
    10,
    '/plan 明天下午见面',
    SENT,
    '下午见面',
    4
  ],
  ['a word composed inside the sent text', SENT, 7, 7, '/plan 明天气天', SENT, '天气', 2],
  [
    'typed text on both sides of the sent text',
    '/plan 明天下午',
    0,
    0,
    '天气/plan 明天下午',
    SENT,
    '天气下午',
    2
  ],
  [
    'a cancelled composition over sent text',
    '/plan 明天下午',
    6,
    8,
    '/plan 明天下午',
    SENT,
    '下午',
    0
  ],
  [
    'a reconversion outside the selection',
    '/plan 明天にほん',
    0,
    0,
    '/plan 明天日本',
    SENT,
    '日本',
    2
  ],
  [
    'sent text that was edited before composing',
    '/plan 明',
    7,
    7,
    '/plan 明天下午',
    SENT,
    '天下午',
    3
  ],
  ['a clear that was not a send', '/plan 明天下午', 10, 10, '/plan 明天下午见面', null, '见面', 2],
  ['emoji sharing a code unit', '/plan 😀', 0, 0, '/plan 😁😀', '/plan 😀', '😁', 2]
])('keeps only unsent text: %s', (_name, text, start, end, settled, sent, value, caret) => {
  expect(textLeftAfterImeClear({ text, start, end }, settled, sent)).toEqual({ value, caret })
})
