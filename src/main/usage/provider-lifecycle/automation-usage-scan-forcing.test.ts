import { describe, expect, it } from 'vitest'
import { refreshForAutomationUsageAttribution } from './automation-usage-scan-forcing'

const COMPLETED_AT = 1_000_000

/** A store whose refresh scans only when forced, joining a scan already in flight. */
function store(lastScanStartedAt: number, inFlightStartedAt: number | null) {
  const scanState = { lastScanStartedAt, lastScanCompletedAt: COMPLETED_AT + 1 }
  let inFlight = inFlightStartedAt
  let clock = COMPLETED_AT + 10
  const scansStarted: number[] = []
  return {
    scansStarted,
    access: {
      getState: () => ({ scanState }),
      isScanning: () => inFlight !== null,
      refresh: async (force: boolean) => {
        if (inFlight !== null) {
          inFlight = null
        } else if (force) {
          scanState.lastScanStartedAt = clock
          scansStarted.push(clock)
        }
        scanState.lastScanCompletedAt = clock++
        return scanState.lastScanStartedAt
      }
    }
  }
}

describe('refreshForAutomationUsageAttribution', () => {
  it('ends on a scan that started after the run completed', async () => {
    // Finished after completion but started before it, so it may have missed the last response.
    const finished = store(COMPLETED_AT - 5, null)
    expect(
      await refreshForAutomationUsageAttribution(finished.access, COMPLETED_AT)
    ).toBeGreaterThan(COMPLETED_AT)
    expect(finished.scansStarted).toHaveLength(1)

    // Joining a scan in flight since before completion is not enough either.
    const inFlight = store(COMPLETED_AT - 5, COMPLETED_AT - 5)
    expect(
      await refreshForAutomationUsageAttribution(inFlight.access, COMPLETED_AT)
    ).toBeGreaterThan(COMPLETED_AT)
    expect(inFlight.scansStarted).toHaveLength(1)

    const fresh = store(COMPLETED_AT + 1, null)
    await refreshForAutomationUsageAttribution(fresh.access, COMPLETED_AT)
    expect(fresh.scansStarted).toHaveLength(0)
  })
})
