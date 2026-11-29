import { afterEach, describe, expect, it, vi } from 'vitest'
import { chat, fakeCodex, launch } from './codex-shared-server-pool-fixture'

afterEach(() => {
  vi.useRealTimers()
})

describe('shared Codex app-server idle stop on lease release', () => {
  it('stops an empty shared app-server after IDLE_SERVER_STOP_MS once all leases close', async () => {
    vi.useFakeTimers()
    const { servers, pool } = fakeCodex()
    const connA = await pool.open(launch(), chat().handlers, { sessionId: 'a', skillRoots: [] })
    const connB = await pool.open(launch(), chat().handlers, { sessionId: 'b', skillRoots: [] })
    expect(servers).toHaveLength(1)

    await connA.close()
    await vi.advanceTimersByTimeAsync(60_000)
    // One lease still active: server must stay running and reuse same server for c.
    const connC = await pool.open(launch(), chat().handlers, { sessionId: 'c', skillRoots: [] })
    expect(servers).toHaveLength(1)

    await connB.close()
    await connC.close()
  })

  it('stops an empty shared app-server after IDLE_SERVER_STOP_MS when last lease leaves', async () => {
    vi.useFakeTimers()
    const { servers, pool } = fakeCodex()
    const connA = await pool.open(launch(), chat().handlers, { sessionId: 'a', skillRoots: [] })
    await connA.close()

    // Before 60s, a new chat reuses the same warm server.
    await vi.advanceTimersByTimeAsync(30_000)
    const connB = await pool.open(launch(), chat().handlers, { sessionId: 'b', skillRoots: [] })
    expect(servers).toHaveLength(1)

    // After closing all leases and waiting 60s, the empty server stops and next open starts fresh.
    await connB.close()
    await vi.advanceTimersByTimeAsync(60_000)
    await pool.open(launch(), chat().handlers, { sessionId: 'c', skillRoots: [] })
    expect(servers).toHaveLength(2)
  })
})
