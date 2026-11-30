import { expect, it, vi } from 'vitest'
import { crewOnBusyHost } from './crew-status-panes.test-fixture'

it.each([2_000, 20_000])(
  'a hook observation on one pane re-projects that pane, not all %i host rows',
  async (fleet) => {
    // A fixed clock: host expiry and the minute full read must not land inside the loop.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.UTC(2026, 10, 1))
    const crew = crewOnBusyHost(fleet)
    try {
      crew.projected.length = 0
      for (let index = 0; index < 5; index++) {
        // Another chat's status changes between tool calls; this crew shows none of it.
        crew.otherChatStatus()
        await crew.round(index)
      }
      expect(crew.projected.length).toBe(5 * crew.workers.length)
      // The crew's own panes and the skipped pane noted before them, whatever the host holds.
      expect(Math.max(...crew.projected)).toBeLessThanOrEqual(crew.workers.length + 2)
      // A removed row changes a shown binding: the rebuild reuses the panes just read.
      crew.projected.length = 0
      await crew.removeWorkerRow(3)
      expect(crew.projected.reduce((sum, rows) => sum + rows, 0)).toBeLessThanOrEqual(
        crew.workers.length + 2
      )
    } finally {
      crew.stop()
      vi.useRealTimers()
    }
  }
)
