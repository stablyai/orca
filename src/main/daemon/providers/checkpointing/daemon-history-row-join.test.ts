import { expect, it } from 'vitest'
import { findRepeatedRows } from './daemon-history-row-join'

it('finds the rows both sides hold, up to a screen that changed since', () => {
  const old = ['a', 'b', 'c', 'd', 'e', '[##  ] 50%', '$ gi']
  expect(findRepeatedRows(old, ['c', 'd', 'e', '[##  ] 50%', '$ git status', 'x'], 5)).toEqual([
    2, 7
  ])
  expect(findRepeatedRows(old, ['c', 'd', 'e', '[####] 100%', '$ git status', 'x'], 5)).toEqual([
    2, 5
  ])
  expect(findRepeatedRows(old, ['c', 'd', 'other', '[##  ] 50%'], 5)).toBeNull()
})

it('keeps rows that only look repeated', () => {
  const run = ['$ make', 'cc a.c', 'cc b.c', 'done']
  expect(findRepeatedRows([...run, ...run], [...run, 'x'], 0)).toBeNull()
  expect(findRepeatedRows(['y', 'y', 'y', 'y'], ['y', 'y', 'y'], 0)).toBeNull()
  expect(findRepeatedRows(['a', '', '', ''], ['', '', '', 'b'], 0)).toBeNull()
})
