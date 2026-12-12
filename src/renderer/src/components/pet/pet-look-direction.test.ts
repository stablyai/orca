import { describe, expect, it } from 'vitest'
import {
  hasPetLookAnimations,
  petLookAnimationName,
  petLookDirectionFromDelta,
  petLookDirectionFromPointer
} from './pet-look-direction'

/** Delta at `degrees` clockwise from up (screen y points down). */
function deltaAt(degrees: number): { x: number; y: number } {
  const radians = (degrees * Math.PI) / 180
  return { x: Math.sin(radians), y: -Math.cos(radians) }
}

describe('petLookDirectionFromDelta', () => {
  it('maps cardinal and intercardinal deltas clockwise from up', () => {
    expect(petLookDirectionFromDelta(0, -1)).toBe(0)
    expect(petLookDirectionFromDelta(1, 0)).toBe(4)
    expect(petLookDirectionFromDelta(0, 1)).toBe(8)
    expect(petLookDirectionFromDelta(-1, 0)).toBe(12)
    expect(petLookDirectionFromDelta(1, -1)).toBe(2)
    expect(petLookDirectionFromDelta(1, 1)).toBe(6)
    expect(petLookDirectionFromDelta(-1, 1)).toBe(10)
    expect(petLookDirectionFromDelta(-1, -1)).toBe(14)
  })

  it('maps every direction center to its index', () => {
    for (let direction = 0; direction < 16; direction++) {
      const delta = deltaAt(direction * 22.5)
      expect(petLookDirectionFromDelta(delta.x, delta.y)).toBe(direction)
    }
  })

  it('quantizes at half-step boundaries, rounding clockwise', () => {
    const cases: [number, number][] = [
      [0, 0],
      [11.24, 0],
      [11.25, 1],
      [33.74, 1],
      [33.75, 2],
      [348.74, 15],
      [348.75, 0],
      [359.99, 0]
    ]
    for (const [degrees, direction] of cases) {
      const delta = deltaAt(degrees)
      expect(petLookDirectionFromDelta(delta.x, delta.y)).toBe(direction)
    }
  })

  it('returns null for a zero delta and handles the up-left wrap sector', () => {
    expect(petLookDirectionFromDelta(0, 0)).toBeNull()
    const delta = deltaAt(337.5)
    expect(petLookDirectionFromDelta(delta.x, delta.y)).toBe(15)
    const wrapped = deltaAt(-11.25)
    expect(petLookDirectionFromDelta(wrapped.x, wrapped.y)).toBe(0)
  })
})

describe('petLookDirectionFromPointer', () => {
  it('measures relative to the pet center', () => {
    const center = { x: 100, y: 100 }
    expect(petLookDirectionFromPointer({ x: 100, y: 0 }, center)).toBe(0)
    expect(petLookDirectionFromPointer({ x: 200, y: 100 }, center)).toBe(4)
    expect(petLookDirectionFromPointer({ x: 100, y: 200 }, center)).toBe(8)
    expect(petLookDirectionFromPointer({ x: 0, y: 100 }, center)).toBe(12)
    expect(petLookDirectionFromPointer(center, center)).toBeNull()
  })
})

describe('look animation availability', () => {
  it('names directions to match the shared look animations', () => {
    expect(petLookAnimationName(0)).toBe('look-0')
    expect(petLookAnimationName(15)).toBe('look-15')
  })

  it('detects any defined look still', () => {
    expect(hasPetLookAnimations(undefined)).toBe(false)
    expect(hasPetLookAnimations({ idle: { row: 0, frames: 6 } })).toBe(false)
    expect(hasPetLookAnimations({ 'look-9': { row: 10, startColumn: 1, frames: 1 } })).toBe(true)
  })
})
