import { describe, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import {
  projectTerminalTailLines,
  projectTerminalVisibleLines
} from '../../../daemon/emulation/terminal-screen-projection'
import { readTerminalComposerTypedText } from '../../../../shared/terminal/input/terminal-composer-draft'
import { redactWorkerTerminalView } from '../../orchestration/terminal-authority/views/worker-terminal-redaction'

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

  it('preserves a Unicode whitespace boundary removed by display trimming', async () => {
    const emulator = new HeadlessEmulator({ cols: 10, rows: 10 })
    try {
      await emulator.write('dcap_ssss\u00a0PermissionDenied\r\n')
      const projection = projectTerminalVisibleLines(emulator)
      expect(projection.lines[0]).toBe('dcap_ssss')
      expect(projection.tailRows[0].trailingSpaces).toBe(1)
      expect(projection.tailRows[1].wrapped).toBe(true)
      expect(
        redactWorkerTerminalView({ tail: projection.lines, tailRows: projection.tailRows }).tail
      ).toEqual(projection.lines)
    } finally {
      emulator.dispose()
    }
  })

  it.each(['\x1b[2K', '\x1b[K'])(
    'clips bottom preview rows to the grid after an alternate screen shrinks (%j)',
    async (eraseLine) => {
      const emulator = new HeadlessEmulator({ cols: 20, rows: 3 })
      try {
        await emulator.write('\x1b[?1049h\x1b[3;1HABCDEFGHIJhidden')
        emulator.resize(10, 3)
        await emulator.write(`\x1b[3;1H${eraseLine}short`)
        expect(emulator.getBottomVisibleLines(1, 3)).toEqual(['short'])
      } finally {
        emulator.dispose()
      }
    }
  )
})

describe('screen composer draft kind', () => {
  it.each([
    {
      paint: '\x1b[2mRun the tests\x1b[22m',
      cursor: 3,
      draft: 'Run the tests',
      typed: '',
      kind: 'suggestion'
    },
    {
      paint: '\x1b[?25l\x1b[7mR\x1b[27m\x1b[2mun the tests\x1b[22m',
      cursor: 3,
      draft: 'Run the tests',
      typed: '',
      kind: 'suggestion'
    },
    {
      paint: 'Run the tests',
      cursor: 16,
      draft: 'Run the tests',
      typed: 'Run the tests',
      kind: 'typed'
    },
    {
      paint: 'Run\x1b[2m the tests\x1b[22m',
      cursor: 6,
      draft: 'Run the tests',
      typed: 'Run',
      kind: 'typed'
    }
  ])(
    'classifies $paint as $kind without changing draft',
    async ({ paint, cursor, draft, typed, kind }) => {
      const emulator = new HeadlessEmulator({ cols: 80, rows: 10 })
      try {
        await emulator.write(
          `Done\r\n${'─'.repeat(80)}\r\n❯ ${paint}\r\n${'─'.repeat(80)}\r\n  ? for shortcuts\x1b[3;${cursor}H`
        )
        expect(readTerminalComposerTypedText(emulator.getCursorLineContext())).toBe(typed)
        for (const projection of [
          projectTerminalVisibleLines(emulator),
          projectTerminalTailLines(emulator, 10)
        ]) {
          expect(projection.draft).toBe(draft)
          expect(projection.draftKind).toBe(kind)
          expect(projection.lines).toEqual([
            'Done',
            '─'.repeat(80),
            '❯',
            '─'.repeat(80),
            '  ? for shortcuts'
          ])
        }
      } finally {
        emulator.dispose()
      }
    }
  )

  it('omits draft kind when there is no draft', async () => {
    const emulator = new HeadlessEmulator({ cols: 80, rows: 10 })
    try {
      await emulator.write('shell output')
      for (const projection of [
        projectTerminalVisibleLines(emulator),
        projectTerminalTailLines(emulator, 10)
      ]) {
        expect(projection).not.toHaveProperty('draft')
        expect(projection).not.toHaveProperty('draftKind')
      }
    } finally {
      emulator.dispose()
    }
  })
})
