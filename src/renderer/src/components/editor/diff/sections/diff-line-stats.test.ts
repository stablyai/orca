import { expect, it } from 'vitest'
import { computeLineStats } from './diff-line-stats'

it('does not count the newline that ends an added or deleted file as one more line', () => {
  expect(computeLineStats('', 'first\nsecond\n', 'added')).toEqual({ added: 2, removed: 0 })
  expect(computeLineStats('first\nsecond\n', '', 'deleted')).toEqual({ added: 0, removed: 2 })
  expect(computeLineStats('', 'first\nsecond', 'added')).toEqual({ added: 2, removed: 0 })
})
