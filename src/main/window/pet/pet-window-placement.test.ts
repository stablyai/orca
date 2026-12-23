import { expect, it } from 'vitest'
import { petWindowAnchorOf, petWindowBounds } from './pet-window-placement'

const laptop = { workArea: { x: 0, y: 25, width: 1440, height: 800 } }
const leftMonitor = { workArea: { x: -1920, y: 0, width: 1920, height: 1040 } }

it('puts a pet back exactly where it was dropped, odd widths and negative displays included', () => {
  const dropped = { x: -1501, y: 333, width: 167, height: 184 }
  const saved = petWindowAnchorOf(dropped)
  expect(petWindowBounds(saved, { width: 167, height: 184 }, [laptop, leftMonitor])).toEqual(
    dropped
  )
})

it('brings a pet saved on an unplugged display back onto a remaining one', () => {
  const saved = petWindowAnchorOf({ x: -1501, y: 333, width: 167, height: 184 })
  expect(petWindowBounds(saved, { width: 167, height: 184 }, [laptop])).toEqual({
    x: 0,
    y: 333,
    width: 167,
    height: 184
  })
})

it('keeps a pet standing on the bottom edge of the upper of two stacked displays', () => {
  const lower = { workArea: { x: 0, y: 0, width: 1920, height: 1080 } }
  const upper = { workArea: { x: 0, y: -1080, width: 1920, height: 1080 } }
  const dropped = { x: 500, y: -184, width: 167, height: 184 }
  expect(
    petWindowBounds(petWindowAnchorOf(dropped), { width: 167, height: 184 }, [lower, upper])
  ).toEqual(dropped)
})
