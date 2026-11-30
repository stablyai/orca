// Perf contract: an unattended host's idle check (once a minute) answers from its one session
// census while a chat agent runs, and lists a daemon holding only ended records once per window,
// not per check.
import { expect, it, vi } from 'vitest'

it('answers ten idle checks of N and 10N quiet relays from one census each', async () => {
  for (const relays of [100, 1_000]) {
    vi.resetModules()
    const { countLiveOrcadDaemonWork } = await import('./orcad-terminal-census')
    let censuses = 0
    const census = (runningRelays: number | undefined) => async () => {
      censuses += 1
      return [
        {
          protocolVersion: 1,
          sessions: [],
          liveRelays: relays,
          ...(runningRelays === undefined ? {} : { runningRelays })
        }
      ]
    }
    let listings = 0
    const listing = (outstanding: number) => async () => {
      listings += 1
      return outstanding
    }
    for (let check = 0; check < 10; check += 1) {
      expect(await countLiveOrcadDaemonWork(census(relays), listing(relays))).toBe(relays)
    }
    expect({ censuses, listings }).toEqual({ censuses: 10, listings: 0 })
    // A daemon that doesn't report its running count is never taken as idle, nor listed.
    expect(await countLiveOrcadDaemonWork(census(undefined), listing(0))).toBe(relays)
    expect(listings).toBe(0)
    // Nothing running, only ended records (one with unread output): listed once, still busy.
    for (let check = 0; check < 10; check += 1) {
      expect(await countLiveOrcadDaemonWork(census(0), listing(1))).toBe(1)
    }
    expect(listings).toBe(1)
  }
})
