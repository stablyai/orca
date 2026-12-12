import { describe, expect, it } from 'vitest'
import { getThinSeamGrabSegments, sameGrabSegments } from './thin-seam-grab-segments'

const seam = { top: 100, bottom: 500, left: 300, right: 301 }

describe('getThinSeamGrabSegments', () => {
  it('keeps the whole seam when no tab row reaches the grab band', () => {
    const farRow = { top: 100, bottom: 136, left: 320, right: 600 }
    expect(getThinSeamGrabSegments(seam, [farRow], 7)).toEqual([{ top: 0, height: 400 }])
  })

  it('cuts the tab row (plus 1px slack) out of the grab area', () => {
    const row = { top: 100, bottom: 136, left: 301, right: 600 }
    expect(getThinSeamGrabSegments(seam, [row], 7)).toEqual([{ top: 37, height: 363 }])
  })

  it('never grows a segment past the seam for a row that starts below it', () => {
    const belowRow = { top: 600, bottom: 636, left: 301, right: 600 }
    expect(getThinSeamGrabSegments(seam, [belowRow], 7)).toEqual([{ top: 0, height: 400 }])
  })

  it('cuts every row of nested groups and merges overlapping gaps', () => {
    const rows = [
      { top: 300, bottom: 336, left: 304, right: 600 },
      { top: 100, bottom: 136, left: 301, right: 600 },
      { top: 330, bottom: 340, left: 301, right: 600 }
    ]
    expect(getThinSeamGrabSegments(seam, rows, 7)).toEqual([
      { top: 37, height: 162 },
      { top: 241, height: 159 }
    ])
  })
})

describe('sameGrabSegments', () => {
  it('compares segment lists by value', () => {
    expect(sameGrabSegments([{ top: 0, height: 4 }], [{ top: 0, height: 4 }])).toBe(true)
    expect(sameGrabSegments([{ top: 0, height: 4 }], [{ top: 1, height: 4 }])).toBe(false)
    expect(sameGrabSegments([], [{ top: 0, height: 4 }])).toBe(false)
  })
})
