// Perf contract: an unattended host's idle check (once a minute) never lists its relays while a
// chat agent runs, and lists a daemon holding only ended records once per window, not per check.
import { expect, it, vi } from 'vitest'

it('answers ten idle checks of N and 10N quiet relays without listing them', async () => {
  for (const relays of [100, 1_000]) {
    vi.resetModules()
    const { countLiveOrcadDaemonWork } = await import('./orcad-terminal-census')
    const generations = async () => [{ protocolVersion: 1, sessions: [], liveRelays: relays }]
    let listings = 0
    const countOutstanding = async () => {
      listings += 1
      return relays
    }
    for (let check = 0; check < 10; check += 1) {
      expect(
        await countLiveOrcadDaemonWork(generations, countOutstanding, async () => true)
      ).toBeGreaterThan(0)
    }
    expect(listings).toBe(0)
    // Nothing running, only ended records (one with unread output): listed once, still busy.
    const endedUnread = async () => {
      listings += 1
      return 1
    }
    for (let check = 0; check < 10; check += 1) {
      expect(await countLiveOrcadDaemonWork(generations, endedUnread, async () => false)).toBe(1)
    }
    expect(listings).toBe(1)
  }
})
