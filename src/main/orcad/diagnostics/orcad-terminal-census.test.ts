import { describe, expect, it } from 'vitest'
import type { DaemonSessionInfo } from '../../daemon/protocol/daemon-session-info'
import { collectOrcadTerminalCensus } from './orcad-terminal-census'

describe('a terminal count whose caller stops', () => {
  it('hands the stop to the daemon inventory and walks no row of a reply that arrives after it', async () => {
    const stop = new AbortController()
    let rowsRead = 0
    const row: DaemonSessionInfo = {
      sessionId: 'session',
      state: 'running',
      shellState: 'ready',
      isAlive: true,
      pid: 1,
      cwd: null,
      cols: 80,
      rows: 24,
      protocolVersion: 67,
      get createdAt() {
        rowsRead += 1
        return 1
      }
    }
    const census = collectOrcadTerminalCensus(
      0,
      (signal) =>
        new Promise((resolve) => {
          // The late reply of an inventory the daemon had already started.
          signal?.addEventListener('abort', () => resolve([row, row, row]))
        }),
      async () => 0,
      stop.signal
    )

    stop.abort(new Error('This server is stopping.'))

    await expect(census).rejects.toThrow(/stopping/)
    expect(rowsRead).toBe(0)
  })
})
