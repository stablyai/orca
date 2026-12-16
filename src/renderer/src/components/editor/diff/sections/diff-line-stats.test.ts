import { expect, it } from 'vitest'
import { computeLineStats } from './diff-line-stats'

it('does not count the newline that ends an added or deleted file as one more line', () => {
  expect(computeLineStats('', 'first\nsecond\n', 'added')).toEqual({ added: 2, removed: 0 })
  expect(computeLineStats('first\nsecond\n', '', 'deleted')).toEqual({ added: 0, removed: 2 })
  expect(computeLineStats('', 'first\nsecond', 'added')).toEqual({ added: 2, removed: 0 })
})

it('counts only real edits when the working file is CRLF and the index blob is LF', () => {
  expect(
    computeLineStats('one\ntwo\nthree\n', 'one\r\ntwo changed\r\nthree\r\n', 'modified')
  ).toEqual({ added: 1, removed: 1 })
})
