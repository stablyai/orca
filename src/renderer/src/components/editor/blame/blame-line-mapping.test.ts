import { expect, it } from 'vitest'
import { mapBufferLinesToHead, splitBlameLines, UNCOMMITTED_LINE } from './blame-line-mapping'

it('keeps an unchanged line committed when a blank line is inserted and text appended', () => {
  // Why: Monaco's empty final row used to match the inserted blank line, so the unchanged line looked uncommitted.
  const head = splitBlameLines('export const a = 1\nexport const b = 2\n')
  const buffer = ['export const a = 1', '', 'export const b = 2', 'export const c = 3']
  expect(Array.from(mapBufferLinesToHead(head, buffer)!)).toEqual([
    0,
    UNCOMMITTED_LINE,
    1,
    UNCOMMITTED_LINE
  ])
})
