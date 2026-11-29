import { expect, it } from 'vitest'
import { botRowCardPlace, ROW_CARD_WIDTH as MIN_BESIDE_WIDTH } from './use-bot-row-card-placement'

// A 28 px row whose 20 px title sits 4 px in from its top and bottom.
const row = { left: 900, top: 100, right: 1180, bottom: 128 }
const title = { left: 924, top: 104, right: 1120, bottom: 124 }

const overlaps = (
  a: { left: number; top: number; right: number; bottom: number },
  b: typeof a
): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

it('opens beside the panel while there is room, clear of the panel edge', () => {
  const place = botRowCardPlace(title, row, 892, 1200)
  expect(place).toEqual({ side: 'left', sideOffset: 924 - 892 + 8, maxWidth: 892 - 16 })
  // Its right edge stops 8 px short of the panel, so it never reaches the row.
  const card = {
    left: title.left - place.sideOffset - place.maxWidth,
    right: title.left - place.sideOffset,
    top: title.top,
    bottom: title.top + 200
  }
  expect(card.right).toBe(884)
  expect(overlaps(card, row)).toBe(false)
})

it('opens below the row, not over it, when the room beside the panel is too narrow', () => {
  const edge = 16 + MIN_BESIDE_WIDTH - 1
  const place = botRowCardPlace(title, { ...row, left: edge }, edge, 480)
  expect(place.side).toBe('bottom')
  const below = {
    left: title.left,
    right: title.left + 256,
    top: title.bottom + place.sideOffset,
    bottom: title.bottom + place.sideOffset + 120
  }
  const above = {
    left: title.left,
    right: title.left + 256,
    top: title.top - place.sideOffset - 120,
    bottom: title.top - place.sideOffset
  }
  expect(overlaps(below, row)).toBe(false)
  expect(overlaps(above, row)).toBe(false)
  expect(place.maxWidth).toBe(480 - 16)
})

it('keeps the room boundary at the minimum width', () => {
  expect(botRowCardPlace(title, row, 16 + MIN_BESIDE_WIDTH, 1200).side).toBe('left')
})

it('needs room for a wider card variant before opening beside the panel', () => {
  // A worker row's 360 px card with 300 px beside the panel goes below its row.
  expect(botRowCardPlace(title, row, 316, 1200, 360).side).toBe('bottom')
  expect(botRowCardPlace(title, row, 376, 1200, 360).side).toBe('left')
})
