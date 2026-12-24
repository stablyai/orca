import { expect, it } from 'vitest'
import { computeLineStats, getDiffSectionLineStats } from './diff-line-stats'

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

const reorderedSection = {
  status: 'modified',
  loading: false,
  originalContent: 'first\nsecond\n',
  modifiedContent: 'second\nfirst\n',
  added: 1,
  removed: 1
}

it('keeps reported counts for reordered lines in a commit-pinned diff', () => {
  expect(getDiffSectionLineStats(reorderedSection, false)).toEqual({ added: 1, removed: 1 })
})

it.each(['staged', 'unstaged', 'untracked'] as const)(
  'estimates counts for a %s diff, whose reported pair can be stale',
  (area) => {
    expect(getDiffSectionLineStats({ ...reorderedSection, area }, false)).toEqual({
      added: 0,
      removed: 0
    })
  }
)

it('estimates counts when a commit-pinned diff is missing a reported count', () => {
  expect(getDiffSectionLineStats({ ...reorderedSection, removed: undefined }, false)).toEqual({
    added: 0,
    removed: 0
  })
})
