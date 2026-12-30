import '../../pty-subprocess/testing/mock-descendant-sweep'
import { expect, it, vi } from 'vitest'
import { registerDaemonPtyAdapterHarness } from '../testing/daemon-pty-adapter-harness.test-fixture'
import { DaemonPtyAdapter } from './daemon-pty-adapter'

const harness = registerDaemonPtyAdapterHarness('orca-oversized-screen-')
const COLS = 400
const ROWS = 1_200

function coloredRow(row: number): string {
  let cells = ''
  for (let column = 0; column < COLS - 12; column += 1) {
    const shade = 100 + ((row + column * 3) % 150)
    cells += `\x1b[38;2;${shade};${250 - (shade % 97)};${shade};48;2;${shade};${shade};${250 - (shade % 89)}m\u2580`
  }
  return `row-${row}-${cells}\x1b[0m\r\n`
}

const rowNumbers = (ansi: string): number[] =>
  [...ansi.matchAll(/row-(\d+)-/g)].map((match) => Number(match[1]))

it('attaches and saves without a gap when a colored screen exceeds one reply', async () => {
  const { adapter } = harness
  const { id } = await adapter.spawn({ cols: COLS, rows: 24, sessionId: 'colored', cwd: '/tmp' })
  const save = async (): Promise<number[]> => {
    const saved = await adapter['parts'].checkpoints.takeSnapshotAndCheckpoint(id, {
      teardown: false,
      forceLiveSnapshot: false,
      requireContinuityProof: false
    })
    expect(saved.checkpoint).toBe('committed')
    return rowNumbers(saved.snapshot?.snapshotAnsi ?? '')
  }

  // Saved in steps, as one step's output is kept only up to a cap.
  let saved: number[] = []
  for (let row = 1; row <= ROWS; row += 1) {
    harness.subprocess.emitData(coloredRow(row))
    if (row % 80 === 0) {
      await vi.waitFor(async () =>
        expect((await adapter.getBufferSnapshot(id, { scrollbackRows: 0 }))?.data).toContain(
          `row-${row}-`
        )
      )
      saved = await save()
    }
  }
  expect(saved).toEqual(Array.from({ length: ROWS }, (_, index) => index + 1))

  const { socketPath, tokenPath } = harness.options
  const withoutHistory = new DaemonPtyAdapter({ socketPath, tokenPath })
  try {
    const attached = await withoutHistory.spawn({ cols: COLS, rows: 24, sessionId: id })
    const rows = rowNumbers(attached.snapshot ?? '')
    expect(attached.isReattach).toBe(true)
    expect(rows.length).toBeGreaterThan(800)
    expect(rows).toEqual(rows.map((_, index) => ROWS - rows.length + 1 + index))
  } finally {
    withoutHistory.dispose()
  }
})

it('attaches when a link on every cell exceeds one reply', async () => {
  const { adapter } = harness
  const { id } = await adapter.spawn({ cols: 160, rows: 24, sessionId: 'linked', cwd: '/tmp' })
  for (let row = 0; row < 1_050; row += 1) {
    let cells = ''
    for (let column = 0; column < 160; column += 1) {
      cells += `\x1b]8;;https://ci.example/r/${row * 400 + column}\x1b\\x`
    }
    harness.subprocess.emitData(`${cells}\x1b]8;;\x1b\\\r\n`)
  }
  harness.subprocess.emitData('LAST-ROW')
  await vi.waitFor(async () =>
    expect((await adapter.getBufferSnapshot(id, { scrollbackRows: 0 }))?.data).toContain('LAST-ROW')
  )

  const { socketPath, tokenPath } = harness.options
  const withoutHistory = new DaemonPtyAdapter({ socketPath, tokenPath })
  try {
    const attached = await withoutHistory.spawn({ cols: 160, rows: 24, sessionId: id })
    expect(attached.isReattach).toBe(true)
    expect(attached.snapshot).toContain('LAST-ROW')
  } finally {
    withoutHistory.dispose()
  }
})
