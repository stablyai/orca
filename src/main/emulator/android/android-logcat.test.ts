import { expect, it } from 'vitest'
import { parseLogcatLine } from './android-logcat'

it('keeps process and thread IDs distinct on threadtime records', () => {
  expect(parseLogcatLine('12-03 09:10:11.123  4312  4521 I Demo    : Ready: 2 items')).toEqual({
    timestamp: '12-03 09:10:11.123',
    pid: 4312,
    tid: 4521,
    level: 'I',
    tag: 'Demo',
    message: 'Ready: 2 items'
  })
})

it('preserves colons in the log tag and message', () => {
  expect(
    parseLogcatLine(
      '12-03 09:10:11.123  4312  4521 W unknown:ReactNative: Request failed: https://example.com/api'
    )
  ).toEqual({
    timestamp: '12-03 09:10:11.123',
    pid: 4312,
    tid: 4521,
    level: 'W',
    tag: 'unknown:ReactNative',
    message: 'Request failed: https://example.com/api'
  })
})

it('reads an empty padded tag without taking it from the message', () => {
  expect(parseLogcatLine('12-03 09:10:11.123  4312  4521 E         : Error: failed')).toEqual({
    timestamp: '12-03 09:10:11.123',
    pid: 4312,
    tid: 4521,
    level: 'E',
    tag: '',
    message: 'Error: failed'
  })
})
