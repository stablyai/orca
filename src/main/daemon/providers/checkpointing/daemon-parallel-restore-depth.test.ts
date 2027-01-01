import '../../pty-subprocess/testing/mock-descendant-sweep'
import { expect, it, vi } from 'vitest'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { attachingRendererViewPtys } from '../../../providers/pty/restore-priority'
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

it('restores the full kept output of hidden terminals while the user opens one terminal after another', async () => {
  const hidden = SESSIONS.slice(0, 5)
  const terminals = []
  for (const sessionId of hidden) {
    await harness.adapter.spawn({ ...size, sessionId })
    terminals.push(harness.subprocess)
  }
  await harness.adapter.disconnectOnly()
  // More than the service keeps, so each app start has to replay a part of it.
  const lines = Array.from({ length: 40_000 }, (_, i) => `row ${i}; ${'x'.repeat(60)}\r\n`)
  for (const terminal of terminals) {
    for (let at = 0; at < lines.length; at += 1000) {
      terminal.emitData(lines.slice(at, at + 1000).join(''))
    }
  }

  const restarted = new DaemonPtyAdapter(harness.options)
  let opened = 0
  const openNext = (): void => {
    attachingRendererViewPtys.delete(`opened-${opened}`)
    opened += 1
    attachingRendererViewPtys.set(`opened-${opened}`, { views: 1, skippedHide: false })
  }
  openNext()
  const opening = setInterval(openNext, 300)
  try {
    const restored = await Promise.all(
      hidden.map((sessionId) => restarted.spawn({ ...size, sessionId }))
    )
    expect(
      restored.map(({ snapshot }) => ['row 35000;', 'row 39999;'].map((r) => snapshot?.includes(r)))
    ).toEqual(hidden.map(() => [true, true]))
  } finally {
    clearInterval(opening)
    attachingRendererViewPtys.delete(`opened-${opened}`)
    restarted.dispose()
  }
})

it('does not reuse the history rebuilt for the previous attach once the terminal printed again', async () => {
  const sessionId = 'reused'
  await harness.adapter.spawn({ ...size, sessionId })
  const print = async (from: number, to: number): Promise<void> => {
    const rows = Array.from({ length: to - from }, (_, i) => `row ${from + i};\r\n`)
    harness.subprocess.emitData(rows.join(''))
    await vi.waitFor(async () => {
      const seen = await harness.adapter.getBufferSnapshot(sessionId, { scrollbackRows: 24 })
      expect(seen?.data).toContain(`row ${to - 1};`)
    })
  }
  await print(0, 3000)
  const first = await harness.adapter.spawn({ ...size, sessionId })
  const again = await harness.adapter.spawn({ ...size, sessionId })
  expect(first.snapshot).toContain('row 0;')
  expect(again.snapshot).toBe(first.snapshot)

  await harness.adapter.spawn({ ...size, sessionId })
  await print(3000, 3100)
  const later = await harness.adapter.spawn({ ...size, sessionId })
  expect(later.snapshot).toContain('row 0;')
  expect(later.snapshot).toContain('row 3099;')
})
