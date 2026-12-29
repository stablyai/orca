import { describe, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'
import { redactWorkerTerminalView } from '../../orchestration/terminal-authority/views/worker-terminal-redaction'
import { setupTerminals } from '../layout/orca-runtime-layout-owner-start-fixture'
import { projectAnsiSnapshot } from '../output/terminal-snapshot-projection'

describe('screen row provenance boundaries', () => {
  it.each([5, 30, 100])(
    'retains actual wrap provenance through ANSI snapshot replay (%i)',
    async (cols) => {
      const original = new HeadlessEmulator({ cols, rows: 30 })
      const restored = new HeadlessEmulator({ cols, rows: 30 })
      try {
        await original.write('界e\u0301 dcap_abcdefghijklmnopqrstuvwx\r\nPermissionDenied\r\n')
        await restored.write(original.getSnapshot().snapshotAnsi)
        const projection = projectTerminalVisibleLines(restored)
        expect(projection).toEqual(projectTerminalVisibleLines(original))
        expect(restored.getVisibleRows().map((row) => row.text)).toEqual(restored.getVisibleLines())
        expect(restored.getBufferTailRows(30).map((row) => row.text)).toEqual(
          restored.getBufferTailLines(30)
        )
        const masked = redactWorkerTerminalView({
          tail: projection.lines,
          tailRows: projection.tailRows,
          source: 'screen'
        })
        expect(masked.tail.join('')).not.toContain('abcdefghijklmnopqrstuvwx')
        expect(masked.tail.join('')).toContain('PermissionDenied')
      } finally {
        original.dispose()
        restored.dispose()
      }
    }
  )

  it('keeps the selected range in screen columns across a blank row and a wide glyph', async () => {
    const emulator = new HeadlessEmulator({ cols: 20, rows: 5 })
    try {
      await emulator.write('one\x1b[7m  \x1b[0m\r\n\r\n\x1b[?25l \x1b[7m界e\u0301\x1b[0m')
      const plain = projectTerminalVisibleLines(emulator)
      const frame = projectTerminalVisibleLines(emulator, { attributes: true })
      expect(frame.lines).toEqual(plain.lines)
      expect(frame.tailRows[0].styles).toMatchObject([{ start: 3, end: 5, inverse: true }])
      expect(plain.tailRows[1]).toEqual({ wrapped: false, trailingSpaces: 0 })
      expect(frame.tailRows[1]).toMatchObject({
        screenRow: 2,
        styles: [{ start: 1, end: 4, inverse: true }]
      })
      expect(frame.cursor).toEqual({ row: 2, col: 4, visible: false })
    } finally {
      emulator.dispose()
    }
  })

  it('keeps the home cursor of an empty provider frame without changing plain reads', async () => {
    const frame = { cols: 80, rows: 24, data: '' }
    expect(await projectAnsiSnapshot(frame)).toEqual({ lines: [] })
    expect(await projectAnsiSnapshot(frame, undefined, true)).toMatchObject({
      lines: [],
      cursor: { row: 0, col: 0, visible: true }
    })
  })

  it('keeps the cursor when a cleared screen has no text to return', async () => {
    const { runtime, terminals } = await setupTerminals(1)
    const handle = terminals[0]!.handle
    runtime.parts.ingestion.onPtyData('pty-1', 'stale\r\n\x1b[2J\x1b[3;5H', 1)
    const read = await runtime.parts.queries.readTerminal(handle, {
      screen: true,
      attributes: true
    })
    expect(read).toMatchObject({
      source: 'screen',
      tail: [],
      cursor: { row: 2, col: 4, visible: true }
    })
  })

  it('does not join across a filtered blank soft row', async () => {
    const emulator = new HeadlessEmulator({ cols: 10, rows: 10 })
    try {
      await emulator.write(`dcap_sssss ${' '.repeat(9)}PermissionDenied\r\n`)
      const projection = projectTerminalVisibleLines(emulator)
      expect(projection.lines).toEqual(['dcap_sssss', 'Permission', 'Denied'])
      expect(projection.tailRows.map((row) => row.wrapped)).toEqual([false, false, true])
      expect(
        redactWorkerTerminalView({ tail: projection.lines, tailRows: projection.tailRows }).tail
      ).toEqual(projection.lines)
    } finally {
      emulator.dispose()
    }
  })
})
