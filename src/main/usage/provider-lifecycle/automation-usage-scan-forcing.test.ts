import { describe, expect, it } from 'vitest'
import { refreshForAutomationUsageAttribution } from './automation-usage-scan-forcing'

const COMPLETED_AT = 1_000_000

/** A store whose refresh scans only when forced and joins a scan in flight. Refresh resolves to when
 *  the scan its sessions came from started. */
function store(
  lastScanStartedAt: number,
  {
    inFlightSince = null,
    otherScanAfterFirst = false
  }: { inFlightSince?: number | null; otherScanAfterFirst?: boolean } = {}
) {
  const scanState = { lastScanStartedAt, lastScanCompletedAt: COMPLETED_AT + 1 }
  let inFlight = inFlightSince
  let sessionsFrom = lastScanStartedAt
  let clock = COMPLETED_AT + 10
  let refreshes = 0
  return {
    refreshes: () => refreshes,
    access: {
      getState: () => ({ scanState }),
      isScanning: () => inFlight !== null,
      refresh: async (force: boolean) => {
        refreshes += 1
        if (inFlight !== null) {
          sessionsFrom = inFlight
          inFlight = null
        } else if (force) {
          scanState.lastScanStartedAt = sessionsFrom = clock++
        }
        scanState.lastScanCompletedAt = clock++
        if (otherScanAfterFirst && refreshes === 1) {
          // Another caller starts a scan the moment this refresh returns.
          inFlight = scanState.lastScanStartedAt = clock++
        }
        return sessionsFrom
      }
    }
  }
}

describe('refreshForAutomationUsageAttribution', () => {
  it('ends on sessions from a scan that started after the run completed', async () => {
    // Finished after completion but started before it, so it may have missed the last response.
    const finished = store(COMPLETED_AT - 5)
    // Joining a scan in flight since before completion is not enough either.
    const inFlight = store(COMPLETED_AT - 5, { inFlightSince: COMPLETED_AT - 5 })
    // Nor is a newer scan's start while that scan is still running.
    const raced = store(COMPLETED_AT - 5, {
      inFlightSince: COMPLETED_AT - 5,
      otherScanAfterFirst: true
    })
    for (const { access } of [finished, inFlight, raced]) {
      expect(await refreshForAutomationUsageAttribution(access, COMPLETED_AT)).toBeGreaterThan(
        COMPLETED_AT
      )
    }

    const fresh = store(COMPLETED_AT + 1)
    expect(await refreshForAutomationUsageAttribution(fresh.access, COMPLETED_AT)).toBe(
      COMPLETED_AT + 1
    )
    expect(fresh.refreshes()).toBe(1)
  })
})
