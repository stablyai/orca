import { describe, expect, it } from 'vitest'
import { mintMspCommandId } from './msp-protocol-errors'

const UUIDV7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function extractTimestampMs(uuid: string): number {
  return Number.parseInt(uuid.replace(/-/g, '').slice(0, 12), 16)
}

describe('mintMspCommandId', () => {
  it('stays strictly monotonic when wall clock steps backward', () => {
    const baseMs = 2_000_000_000_000
    const first = mintMspCommandId(baseMs)
    const stepBackSmall = mintMspCommandId(baseMs - 1)
    const stepBackLarge = mintMspCommandId(baseMs - 5_000)
    const stepBackAgain = mintMspCommandId(baseMs - 1)

    expect(first).toMatch(UUIDV7_PATTERN)
    expect(stepBackSmall).toMatch(UUIDV7_PATTERN)
    expect(stepBackLarge).toMatch(UUIDV7_PATTERN)
    expect(stepBackAgain).toMatch(UUIDV7_PATTERN)
    expect(extractTimestampMs(first)).toBe(baseMs)
    expect(stepBackSmall > first).toBe(true)
    expect(stepBackLarge > stepBackSmall).toBe(true)
    expect(stepBackAgain > stepBackLarge).toBe(true)
  })

  it('stays strictly monotonic across same-millisecond 12-bit sequence overflow', () => {
    const baseMs = 2_000_000_100_000
    let prev = mintMspCommandId(baseMs)
    expect(prev).toMatch(UUIDV7_PATTERN)

    for (let i = 0; i < 4105; i += 1) {
      const next = mintMspCommandId(baseMs)
      expect(next).toMatch(UUIDV7_PATTERN)
      expect(next > prev).toBe(true)
      prev = next
    }

    expect(extractTimestampMs(prev)).toBeGreaterThanOrEqual(baseMs + 1)

    const afterAdvance = mintMspCommandId(baseMs + 10)
    expect(afterAdvance).toMatch(UUIDV7_PATTERN)
    expect(afterAdvance > prev).toBe(true)
    expect(extractTimestampMs(afterAdvance)).toBe(baseMs + 10)
  })
})
