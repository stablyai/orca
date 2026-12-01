// Perf contract: an unattended host's idle check (once a minute) answers from its one session
// census while a chat agent runs, and lists a daemon holding only ended records once, however long
// the host idles, until its records or a relay request change them.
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
    const listing =
      (outstanding: number, settled = true) =>
      async () => {
        listings += 1
        return { count: outstanding, settled }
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
    // Hours of idle checks over unchanged records add no listing.
    vi.useFakeTimers()
    for (let check = 0; check < 600; check += 1) {
      vi.advanceTimersByTime(60_000)
      expect(await countLiveOrcadDaemonWork(census(0), listing(1))).toBe(1)
    }
    vi.useRealTimers()
    expect(listings).toBe(1)
    // A relay request (an attach reading the output, say) or a changed record asks again, once.
    let revision = 0
    const activity = () => revision
    revision += 1
    expect(await countLiveOrcadDaemonWork(census(0), listing(0), activity)).toBe(0)
    expect(await countLiveOrcadDaemonWork(census(0), listing(0), activity)).toBe(0)
    expect(listings).toBe(2)
    // An agent still draining its output after exit is asked about each check until it settles:
    // the daemon's own transition is seen without a request from this host.
    revision += 1
    expect(await countLiveOrcadDaemonWork(census(0), listing(1, false), activity)).toBe(1)
    expect(await countLiveOrcadDaemonWork(census(0), listing(0), activity)).toBe(0)
    expect(await countLiveOrcadDaemonWork(census(0), listing(0), activity)).toBe(0)
    expect(listings).toBe(4)
  }
})
