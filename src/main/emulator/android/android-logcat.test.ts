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
