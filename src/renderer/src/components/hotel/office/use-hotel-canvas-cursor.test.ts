// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { HotelCamera, HotelHitBox } from './hotel-scene'
import { useHotelCanvasCursor } from './use-hotel-canvas-cursor'

const VIEW = { width: 300, height: 300 }
const resident = (key: string, x: number): HotelHitBox => ({
  kind: 'resident',
  key,
  x,
  y: 100,
  w: 10,
  h: 10
})

function cursorOver(hits: HotelHitBox[]) {
  const camera: { current: HotelCamera } = { current: { scale: 1, ox: 0, oy: 0 } }
  // Hits stay as last drawn, with the camera of that draw, until the next frame.
  const deps = {
    hits: { current: hits },
    hitsCamera: { current: camera.current },
    size: { current: VIEW },
    camera,
    selectedKey: () => null,
    onCursor: () => {},
    changed: () => {}
  }
  const cursor = renderHook(() => useHotelCanvasCursor(deps)).result.current
  /** Where a resident is on screen under the camera now (its world position is its drawn x). */
  const screenX = (key: string): number => {
    const hit = hits.find((entry) => entry.key === key)!
    return hit.x * camera.current.scale + camera.current.ox
  }
  return { cursor, camera, screenX }
}

it('keeps the focused resident on screen through moves made before the next draw, and on return', () => {
  const { cursor, screenX } = cursorOver([
    resident('a', 100),
    resident('b', 500),
    resident('c', 600)
  ])
  cursor.place('a')
  cursor.start()
  cursor.move(1, 0)
  cursor.move(1, 0)
  expect(cursor.current()).toBe('c')
  expect(screenX('c')).toBeGreaterThanOrEqual(0)
  expect(screenX('c') + 10).toBeLessThanOrEqual(VIEW.width)
})

it('brings a remembered cursor back into view when the keyboard returns', () => {
  const { cursor, screenX } = cursorOver([resident('a', 100), resident('far', 1000)])
  cursor.place('far')
  cursor.start()
  expect(cursor.current()).toBe('far')
  expect(screenX('far')).toBeGreaterThanOrEqual(0)
  expect(screenX('far') + 10).toBeLessThanOrEqual(VIEW.width)
})
