import '../../pty-subprocess/testing/mock-descendant-sweep'
import { expect, it, vi } from 'vitest'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { registerDaemonPtyAdapterHarness } from '../testing/daemon-pty-adapter-harness.test-fixture'

const harness = registerDaemonPtyAdapterHarness('orca-parallel-restore-')
const SESSIONS = Array.from({ length: 12 }, (_, i) => `long-${i}`)
const size = { cols: 80, rows: 24, cwd: '/tmp' }

it('restores the full stored history of every terminal when an app start reattaches many at once', async () => {
  for (const sessionId of SESSIONS) {
    await harness.adapter.spawn({ ...size, sessionId })
    const lines = Array.from({ length: 4000 }, (_, i) => `${sessionId} row ${i};\r\n`).join('')
    harness.subprocess.emitData(lines)
    await vi.waitFor(async () => {
      const seen = await harness.adapter.getBufferSnapshot(sessionId, { scrollbackRows: 24 })
      expect(seen?.data).toContain(`${sessionId} row 3999;`)
    })
  }
  await harness.adapter.disconnectOnly()

  const restarted = new DaemonPtyAdapter(harness.options)
  try {
    const restored = await Promise.all(
      SESSIONS.map((sessionId) => restarted.spawn({ ...size, sessionId }))
    )
    const missing = SESSIONS.filter((id, i) => !restored[i].snapshot?.includes(`${id} row 0;`))
    expect(missing).toEqual([])
  } finally {
    restarted.dispose()
  }
})
