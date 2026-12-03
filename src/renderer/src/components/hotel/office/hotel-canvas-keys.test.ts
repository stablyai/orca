import { describe, expect, it } from 'vitest'
import type { HotelHitBox } from './hotel-scene'
import {
  hotelCameraShowing,
  hotelResidentInDirection,
  hotelResidentNearest,
  hotelResidentsInView
} from './hotel-canvas-keys'
import { hotelStaticResolution } from './hotel-static-layer'

const box = (key: string, x: number, y: number): HotelHitBox => ({
  kind: 'resident',
  key,
  x,
  y,
  w: 10,
  h: 10
})
// A 3×3 grid of residents, 100 px apart, plus a mail bubble that is never a cursor stop.
const grid = [
  ...['a', 'b', 'c'].flatMap((row, r) =>
    [0, 1, 2].map((column) => box(`${row}${column}`, column * 100, r * 100))
  ),
  { kind: 'exchange', key: 'mail', x: 150, y: 0, w: 10, h: 10 } satisfies HotelHitBox
]

describe('hotel canvas keyboard geometry', () => {
  it('moves to the nearest resident straight ahead, and nowhere past the edge', () => {
    expect(hotelResidentInDirection(grid, 'b1', 1, 0)).toBe('b2')
    expect(hotelResidentInDirection(grid, 'b1', -1, 0)).toBe('b0')
    expect(hotelResidentInDirection(grid, 'b1', 0, 1)).toBe('c1')
    expect(hotelResidentInDirection(grid, 'a0', 0, -1)).toBeNull()
    expect(hotelResidentInDirection(grid, 'a1', 1, 0)).toBe('a2')
  })

  it('starts mid-view and counts only residents whose centre is in view', () => {
    expect(hotelResidentNearest(grid, 104, 104)).toBe('b1')
    expect(hotelResidentsInView(grid, { width: 160, height: 160 })).toBe(4)
    expect(hotelResidentsInView(grid, { width: 400, height: 400 })).toBe(9)
  })

  it('moves the view only when the cursor would be near or past its edge', () => {
    const camera = { scale: 1, ox: 0, oy: 0 }
    const view = { width: 300, height: 300 }
    expect(hotelCameraShowing(camera, box('in', 100, 100), view)).toBe(camera)
    expect(hotelCameraShowing(camera, box('out', 500, 100), view)).toEqual({
      scale: 1,
      ox: -355,
      oy: 45
    })
  })
})

describe('hotelStaticResolution', () => {
  it('never renders the still office sharper than the screen shows it, nor coarser than half', () => {
    expect(hotelStaticResolution(2)).toBe(1)
    expect(hotelStaticResolution(1)).toBe(1)
    for (const deviceScale of [0.9, 0.5, 0.3, 0.06]) {
      const resolution = hotelStaticResolution(deviceScale)
      expect(resolution).toBeGreaterThanOrEqual(deviceScale)
      expect(resolution).toBeLessThan(deviceScale * 2)
    }
  })
})
