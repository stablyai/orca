import { describe, expect, it } from 'vitest'
import { homeBotsColumnCount, splitIntoColumns } from './home-bots-columns'

describe('homeBotsColumnCount', () => {
  it.each([
    [744, 2],
    [834, 2],
    [1032, 2],
    [1194, 3],
    [1210, 3],
    [1376, 3]
  ])('fits %i pt to %i columns', (width, columns) => {
    expect(homeBotsColumnCount(width)).toBe(columns)
  })

  it('keeps one column below the wide layout', () => {
    expect(homeBotsColumnCount(390)).toBe(1)
    expect(homeBotsColumnCount(699)).toBe(1)
  })

  it('never goes past three columns', () => {
    expect(homeBotsColumnCount(2560)).toBe(3)
  })
})

describe('splitIntoColumns', () => {
  const rows = (count: number) => Array.from({ length: count }, (_, index) => index)

  it('always returns one track per column, empty when there are fewer rows', () => {
    expect(splitIntoColumns(rows(0), 3)).toEqual([[], [], []])
    expect(splitIntoColumns(rows(1), 3)).toEqual([[0], [], []])
    expect(splitIntoColumns(rows(2), 3)).toEqual([[0], [1], []])
  })

  it('reads down each column in list order, the first columns one longer', () => {
    expect(splitIntoColumns(rows(3), 3)).toEqual([[0], [1], [2]])
    expect(splitIntoColumns(rows(4), 3)).toEqual([[0, 1], [2], [3]])
    expect(splitIntoColumns(rows(5), 3)).toEqual([[0, 1], [2, 3], [4]])
    expect(splitIntoColumns(rows(5), 2)).toEqual([
      [0, 1, 2],
      [3, 4]
    ])
  })

  it('keeps every row exactly once for a long list', () => {
    const tracks = splitIntoColumns(rows(23), 3)
    expect(tracks.map((track) => track.length)).toEqual([8, 8, 7])
    expect(tracks.flat()).toEqual(rows(23))
  })

  it('returns one track holding every row for a single column', () => {
    expect(splitIntoColumns(rows(5), 1)).toEqual([rows(5)])
  })
})
