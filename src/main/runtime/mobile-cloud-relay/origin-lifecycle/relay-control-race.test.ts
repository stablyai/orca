import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpenedControl } from './relay-control-failover'
import {
  CONTROL_RACE_DEGRADED_STAGGER_MS,
  CONTROL_RACE_STAGGER_MS,
  openRacedControl
} from './relay-control-race'

const PRIMARY = 'https://primary.example.test'
const ALTERNATE = 'https://alternate.example.test'

function race(staggerMs?: number): { dials: string[]; failPrimary: () => void } {
  const dials: string[] = []
  let failPrimary = (): void => {}
  void openRacedControl({
    primaryUrl: PRIMARY,
    alternateUrl: ALTERNATE,
    isClosed: () => false,
    staggerMs,
    open: (url) => {
      dials.push(url)
      return new Promise<OpenedControl>((_resolve, reject) => {
        if (url === PRIMARY) {
          failPrimary = () => reject(new Error('relay_control_closed_1006'))
        }
      })
    }
  }).catch(() => {})
  return { dials, failPrimary: () => failPrimary() }
}

describe('openRacedControl stagger', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('dials the alternate after the healthy stagger, but later while recovery is degraded', async () => {
    const healthy = race(CONTROL_RACE_STAGGER_MS)
    const degraded = race(CONTROL_RACE_DEGRADED_STAGGER_MS)

    await vi.advanceTimersByTimeAsync(CONTROL_RACE_STAGGER_MS)
    expect(healthy.dials).toEqual([PRIMARY, ALTERNATE])
    expect(degraded.dials).toEqual([PRIMARY])

    await vi.advanceTimersByTimeAsync(CONTROL_RACE_DEGRADED_STAGGER_MS - CONTROL_RACE_STAGGER_MS)
    expect(degraded.dials).toEqual([PRIMARY, ALTERNATE])
  })

  it('still falls to the alternate at once when a degraded primary fails', async () => {
    const degraded = race(CONTROL_RACE_DEGRADED_STAGGER_MS)
    degraded.failPrimary()
    await vi.advanceTimersByTimeAsync(0)

    expect(degraded.dials).toEqual([PRIMARY, ALTERNATE])
  })
})
