import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  browserTouchReleaseVelocity,
  recordBrowserTouchSample,
  startBrowserTouchFling,
  type BrowserTouchSample
} from './browser-touch-fling'

function samplesOf(points: [number, number][]): BrowserTouchSample[] {
  const samples: BrowserTouchSample[] = []
  for (const [y, now] of points) {
    recordBrowserTouchSample(samples, { x: 0, y, now })
  }
  return samples
}

function runFling(velocity: { x: number; y: number }, jitter: number[]) {
  let clock = 0
  const emits: { dx: number; dy: number }[] = []
  let done = false
  startBrowserTouchFling(
    velocity,
    (dx, dy) => emits.push({ dx, dy }),
    () => {
      done = true
    },
    () => clock
  )
  for (let i = 0; !done && i < 1000; i += 1) {
    clock += 24 + jitter[i % jitter.length]!
    vi.advanceTimersByTime(24)
  }
  return { emits, sumY: emits.reduce((sum, e) => sum + e.dy, 0) }
}

describe('browser touch fling', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('measures a uniform swipe over its last 100ms', () => {
    const samples = samplesOf([
      [0, 0],
      [-32, 16],
      [-64, 32],
      [-96, 48],
      [-128, 64],
      [-160, 80],
      [-192, 96],
      [-224, 112],
      [-256, 128]
    ])
    expect(samples[0]?.now).toBe(32)
    expect(browserTouchReleaseVelocity(samples, 130)).toEqual({ x: 0, y: -2 })
  })

  it('treats a rest before lift as no fling, and unchanged positions never restamp it', () => {
    const samples = samplesOf([
      [0, 0],
      [-30, 16],
      [-60, 32],
      [-60, 70]
    ])
    expect(samples.at(-1)?.now).toBe(32)
    expect(browserTouchReleaseVelocity(samples, 82)).toBeNull()
    expect(browserTouchReleaseVelocity(samples, 70)).not.toBeNull()
  })

  it('rejects slow releases and caps fast ones', () => {
    expect(
      browserTouchReleaseVelocity(
        samplesOf([
          [0, 0],
          [-4, 20]
        ]),
        20
      )
    ).toBeNull()
    const fast = browserTouchReleaseVelocity(
      samplesOf([
        [0, 0],
        [-400, 20]
      ]),
      20
    )
    expect(fast).toEqual({ x: 0, y: -6 })
  })

  it('glides the closed-form distance however the ticks jitter', () => {
    vi.useFakeTimers()
    const steady = runFling({ x: 0, y: 2 }, [0])
    const jittery = runFling({ x: 0, y: 2 }, [7, -5, 31, 2])
    // v0 * tau - stopVelocity * tau
    expect(steady.sumY).toBeCloseTo(500 * (2 - 0.12), 6)
    expect(jittery.sumY).toBeCloseTo(steady.sumY, 6)
    expect(steady.emits.length).toBeLessThanOrEqual(125)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops emitting once cancelled', () => {
    vi.useFakeTimers()
    const emit = vi.fn()
    const onDone = vi.fn()
    const cancel = startBrowserTouchFling({ x: 0, y: 3 }, emit, onDone)
    vi.advanceTimersByTime(48)
    const sent = emit.mock.calls.length
    cancel()
    vi.advanceTimersByTime(3000)
    expect(sent).toBeGreaterThan(0)
    expect(emit).toHaveBeenCalledTimes(sent)
    expect(onDone).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
