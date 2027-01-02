// Pin SGR intensity-reset ordering and cursor restoration after wrap-pending replay.
import { describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/headless'
import { SerializeAddon } from '@xterm/addon-serialize'
import { HeadlessEmulator } from '../headless-emulator'
import { collectHeadlessOscLinkRanges } from '../headless-osc-link-ranges'
import {
  CONFIRMED_SHELL_MODE_RESET,
  POST_REPLAY_REATTACH_RESET
} from '../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import {
  readSavedCursorRegister,
  serializeWithAbsoluteCursor
} from '#shared/terminal/replay/terminal-serialize-absolute-cursor'

type TerminalHarness = { terminal: Terminal; addon: SerializeAddon }

function createTerminal(cols = 10, rows = 5, scrollback = 100): TerminalHarness {
  const terminal = new Terminal({ cols, rows, scrollback, allowProposedApi: true })
  const addon = new SerializeAddon()
  terminal.loadAddon(addon)
  return { terminal, addon }
}

function write(terminal: Terminal, data: string): Promise<void> {
  return new Promise((resolve) => terminal.write(data, () => resolve()))
}

async function replay(data: string, cols = 10, rows = 5, scrollback = 100): Promise<Terminal> {
  const { terminal } = createTerminal(cols, rows, scrollback)
  await write(terminal, data)
  return terminal
}

function cellAt(
  terminal: Terminal,
  viewportRow: number,
  col: number
): NonNullable<
  ReturnType<NonNullable<ReturnType<Terminal['buffer']['active']['getLine']>>['getCell']>
> {
  const buffer = terminal.buffer.active
  const line = buffer.getLine(buffer.baseY + viewportRow)
  if (!line) {
    throw new Error(`no line at viewport row ${viewportRow}`)
  }
  const cell = line.getCell(col)
  if (!cell) {
    throw new Error(`no cell at ${viewportRow},${col}`)
  }
  return cell
}

function visibleText(terminal: Terminal): string[] {
  const buffer = terminal.buffer.active
  const lines: string[] = []
  for (let row = 0; row < terminal.rows; row += 1) {
    lines.push(buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? '')
  }
  return lines
}

async function roundTripStyles(source: string): Promise<Terminal> {
  const { terminal, addon } = createTerminal()
  await write(terminal, source)
  return replay(addon.serialize())
}

it('keeps selective erase protection on printed cells without protecting new output', async () => {
  const restored = await roundTripStyles('\x1b[36m\x1b[1"qA\x1b[0"qB\x1b[1"qC\x1b[0"q')
  await write(restored, 'D\x1b[?2K')
  expect(visibleText(restored)[0]).toBe('A C')
  expect(cellAt(restored, 0, 2).getFgColor()).toBe(6)
})

describe('SGR intensity round-trip (addon patch)', () => {
  it('restores bold set immediately after dim is cleared (minimized repro)', async () => {
    const restored = await roundTripStyles('\x1b[2mA\x1b[22m\x1b[1mB')
    const b = cellAt(restored, 0, 1)
    expect(b.getChars()).toBe('B')
    expect(!!b.isBold()).toBe(true)
    expect(!!b.isDim()).toBe(false)
  })
})

it('removes wrap filler after an erased row ends in a joiner', () => {
  const source = new HeadlessEmulator({ cols: 10, rows: 4 })
  const restored = new HeadlessEmulator({ cols: 10, rows: 4 })
  try {
    source.writeSync('1234567890abcde\x1b[Ha\u200d\x1b[K')
    restored.writeSync(source.getSnapshot().snapshotAnsi)
    expect(restored.getVisibleLines().slice(0, 2)).toEqual(['a\u200d', 'abcde'])
  } finally {
    source.dispose()
    restored.dispose()
  }
})

it('preserves the whole anonymous link at a pending wrap above a painted background', async () => {
  const uri = 'https://example.org/open'
  const restored = await roundTripStyles(
    `\x1b[44m\x1b[2J01234\x1b]8;;${uri}\x0756789\x1b]8;;\x07\x1b[0m`
  )
  await write(restored, 'X')
  expect(collectHeadlessOscLinkRanges(restored, undefined)).toEqual([
    { row: 0, startCol: 5, endCol: 10, uri }
  ])
  expect(visibleText(restored).slice(0, 2)).toEqual(['0123456789', 'X'])
  restored.dispose()
})

it('keeps the linked prompt when narrowing splits a line across the scrollback limit', async () => {
  const emulator = new HeadlessEmulator({ cols: 8, rows: 2, scrollback: 1 })
  const uri = 'https://example.org/open'
  try {
    emulator.writeSync(`AAAAAAAA\r\nBB\r\nCCCCCCCC\r\n\x1b]8;;${uri}\x07P>\x1b]8;;\x07`)
    emulator.resize(2, 2)
    const snapshot = emulator.getSnapshot()
    const restored = await replay((snapshot.scrollbackAnsi ?? '') + snapshot.snapshotAnsi, 2, 2, 1)
    expect(visibleText(restored)).toEqual(['CC', 'P>'])
    expect(snapshot.oscLinks).toEqual([{ row: 2, startCol: 0, endCol: 2, uri }])
    restored.dispose()
  } finally {
    emulator.dispose()
  }
})

it('keeps a printed space linked without linking the erased half of a wide glyph', async () => {
  const emulator = new HeadlessEmulator({ cols: 10, rows: 5 })
  const uri = 'https://example.org/keep'
  try {
    emulator.writeSync(
      `\x1b[7m\x1b]8;;https://example.org/gone\x07漢\x1b]8;;\x07\x1b[m\x1b]8;;${uri}\x07 字\x1b]8;;\x07\x1b[1;2H\x1b[@`
    )
    const snapshot = emulator.getSnapshot()
    const expected = [{ row: 0, startCol: 3, endCol: 6, uri }]
    expect(snapshot.oscLinks).toEqual(expected)
    const restored = await replay(snapshot.snapshotAnsi)
    expect(collectHeadlessOscLinkRanges(restored, undefined)).toEqual(expected)
    restored.dispose()
  } finally {
    emulator.dispose()
  }
})

it('does not relink replacement text after narrowing clips an inverse wide glyph', () => {
  const source = new HeadlessEmulator({ cols: 6, rows: 3 })
  const restored = new HeadlessEmulator({ cols: 4, rows: 3 })
  try {
    source.writeSync(
      '\x1b[?1049h\x1b[H\x1b[7m\x1b]8;;https://example.org/doc\x07abc漢\x1b]8;;\x07\x1b[m'
    )
    source.resize(4, 3)
    const snapshot = source.getSnapshot()
    expect(snapshot.oscLinks).toEqual([
      { row: 0, startCol: 0, endCol: 3, uri: 'https://example.org/doc' }
    ])
    restored.writeSync(snapshot.rehydrateSequences + snapshot.snapshotAnsi)
    restored.setRestoredOscLinks(snapshot.oscLinks)
    restored.writeSync('\x1b[Hxxxx')
    expect(restored.getSnapshot().oscLinks).toEqual([])
  } finally {
    source.dispose()
    restored.dispose()
  }
})

it('preserves overlapping OSC 8 fallback order without relinking a separate overwritten row', () => {
  const emulator = new HeadlessEmulator({ cols: 10, rows: 5 })
  const first = { row: 0, startCol: 0, endCol: 3, uri: 'mailto:a@example.org' }
  const hidden = { ...first, uri: 'https://example.org/older' }
  const separate = { row: 1, startCol: 0, endCol: 3, uri: 'https://example.org/other' }
  try {
    emulator.writeSync(
      `\x1b]8;;${first.uri}\x07DOC\x1b]8;;\x07\r\n\x1b]8;;${separate.uri}\x07LOG\x1b]8;;\x07`
    )
    emulator.setRestoredOscLinks([first, separate, hidden])
    emulator.writeSync('\x1b[Hnew\r\nnew')
    expect(emulator.getSnapshot().oscLinks).toEqual([first, hidden])
  } finally {
    emulator.dispose()
  }
})

describe('cursor restore after wrap-pending replay (absolute-cursor hardening)', () => {
  const REPRO = '0123456789\x1b[3;5H'

  it('HeadlessEmulator snapshot restores the exact cursor (minimized repro)', async () => {
    const emulator = new HeadlessEmulator({ cols: 10, rows: 5 })
    expect(emulator.writeSync(REPRO)).toBe(true)
    const snapshot = emulator.getSnapshot()
    const restored = await replay(snapshot.snapshotAnsi)
    expect(restored.buffer.active.cursorX).toBe(4)
    expect(restored.buffer.active.cursorY).toBe(2)
    expect(visibleText(restored)[0]).toBe('0123456789')
    emulator.dispose()
  })

  it('restores scrolled-back buffers with the cursor at its base-relative spot', async () => {
    const { terminal, addon } = createTerminal(10, 3, 50)
    for (let i = 0; i < 8; i += 1) {
      await write(terminal, `line${i}\r\n`)
    }
    await write(terminal, '\x1b[2;3H')
    const source = { x: terminal.buffer.active.cursorX, y: terminal.buffer.active.cursorY }
    const restored = await replay(serializeWithAbsoluteCursor(addon, terminal), 10, 3, 50)
    expect(restored.buffer.active.cursorX).toBe(source.x)
    expect(restored.buffer.active.cursorY).toBe(source.y)
    expect(visibleText(restored)).toEqual(visibleText(terminal))
    expect(restored.buffer.active.length).toBe(terminal.buffer.active.length)
  })
})

describe('pending-wrap cursor after replay (STA-16354)', () => {
  // 10x8 grid, header rows 1-3; ten characters fill a row and leave the wrap pending.
  const HEADER = 'HEADER1\r\nHEADER2\r\nHEADER3'

  async function replayWithSavedCursor(source: string): Promise<Terminal> {
    const { terminal, addon } = createTerminal(10, 8)
    await write(terminal, source)
    return replay(
      serializeWithAbsoluteCursor(addon, terminal, undefined, readSavedCursorRegister(terminal)),
      10,
      8
    )
  }

  function trimmedText(terminal: Terminal): string[] {
    return visibleText(terminal).map((line) => line.trimEnd())
  }

  const cases: {
    name: string
    source: string
    suffix: string
    rows: string[]
    cursor: number[]
  }[] = [
    {
      name: 'with origin mode',
      source: `${HEADER}\x1b[4;8r\x1b[?6h\x1b[5;1H0123456789`,
      suffix: 'X\r\nburst1',
      rows: ['HEADER1', 'HEADER2', 'HEADER3', '', '', '0123456789', 'X', 'burst1'],
      cursor: [6, 7]
    },
    {
      name: 'with a saved cursor',
      source: `${HEADER}\x1b[6;3H\x1b7\x1b[8;1H0123456789`,
      suffix: '\x1b8burst1',
      rows: ['HEADER1', 'HEADER2', 'HEADER3', '', '', '  burst1', '', '0123456789'],
      cursor: [8, 5]
    },
    {
      name: 'with wrapping off now but on at the saved cursor',
      source: `${HEADER}\x1b[5;9H\x1b7\x1b[?7l\x1b[4;10H`,
      suffix: 'xy\x1b8ABC',
      rows: ['HEADER1', 'HEADER2', 'HEADER3', '         y', '        AB', 'C', '', ''],
      cursor: [1, 5]
    },
    {
      name: 'after saving no-wrap at home on a blank screen',
      source: '\x1b[?7l\x1b7\x1b[?7h',
      suffix: '\x1b8123456789ABC',
      rows: ['123456789C', '', '', '', '', '', '', ''],
      cursor: [10, 0]
    },
    {
      name: 'on a row above the last written row',
      source: '\x1b[3;1Hzzz\x1b[1;1Habcdefghij',
      suffix: 'X',
      rows: ['abcdefghij', 'X', 'zzz', '', '', '', '', ''],
      cursor: [1, 1]
    },
    {
      name: 'after a styled wide edge cell',
      source: `${HEADER}\x1b[4;8r\x1b[8;1H01234567\x1b[1;31m界\x1b[0;32m`,
      suffix: 'X',
      rows: ['HEADER1', 'HEADER2', 'HEADER3', '', '', '', '01234567界', 'X'],
      cursor: [1, 7]
    },
    {
      name: 'after the edge was erased, keeping the saved cursor',
      source: `${HEADER}\x1b[6;3H\x1b7\x1b[4;8r\x1b[8;1H0123456789\x1b[44m\x1b[2K`,
      suffix: 'X\x1b8Y',
      rows: ['HEADER1', 'HEADER2', 'HEADER3', '', '', '  Y', '', 'X'],
      cursor: [3, 5]
    }
  ]

  for (const { name, source, suffix, rows, cursor } of cases) {
    it(`continues output where the source would ${name}`, async () => {
      const restored = await replayWithSavedCursor(source)
      await write(restored, suffix)
      expect(trimmedText(restored)).toEqual(rows)
      expect([restored.buffer.active.cursorX, restored.buffer.active.cursorY]).toEqual(cursor)
    })
  }

  it.each([
    ['normal screen', '', '\x1b[0m'],
    ['alternate screen', '\x1b[?1049h', '\x1b[0m'],
    ['alternate screen with a colored pen', '\x1b[?1049h', '']
  ])('keeps rows painted below a full last line on the %s', async (_name, enter, pen) => {
    const { terminal, addon } = createTerminal(10, 5)
    await write(terminal, `${enter}\x1b[44m\x1b[2J\x1b[H0123456789${pen}`)
    const restored = await replay(addon.serialize())
    expect([1, 2, 3, 4].map((row) => cellAt(restored, row, 9).getBgColor())).toEqual([4, 4, 4, 4])
    await write(restored, 'X')
    expect(visibleText(restored).slice(0, 2)).toEqual(['0123456789', 'X'])
  })

  it('keeps a style saved at home separate from the live style', async () => {
    const restored = await replayWithSavedCursor('\x1b[1;32m\x1b7\x1b[0m\x1b[3;1H\x1b[31mLOG')
    await write(restored, '!\x1b8PASS')
    const saved = cellAt(restored, 0, 0)
    const live = cellAt(restored, 2, 3)
    expect(saved.getFgColor()).toBe(2)
    expect(saved.isBold()).toBeTruthy()
    expect(live.getFgColor()).toBe(1)
    expect(live.isBold()).toBeFalsy()
  })

  it('keeps the color saved before underlining starts, even at home', async () => {
    const restored = await replayWithSavedCursor('\x1b[58:5:178m\x1b7\x1b[3;1H\x1b[58:2::9:81:201m')
    await write(restored, '\x1b[4mL\x1b8\x1b[4mS')
    expect(cellAt(restored, 0, 0).getUnderlineColor()).toBe(178)
    expect(cellAt(restored, 2, 0).getUnderlineColor()).toBe(0x0951c9)
  })

  it('applies a pending underline color only to new text on the alternate screen', async () => {
    const restored = await replayWithSavedCursor('\x1b[?1049h\x1b[4mU\x1b[0m\x1b[58:5:178m')
    await write(restored, '\x1b[4mV')
    expect(cellAt(restored, 0, 0).getUnderlineColor()).toBe(-1)
    expect(cellAt(restored, 0, 1).getUnderlineColor()).toBe(178)
    await write(restored, '\x1b[?1049l\x1b[4mX')
    expect(cellAt(restored, 0, 0).getUnderlineColor()).toBe(-1)
  })

  it.each(['full', 'frame-only'])(
    'keeps the shell and alternate screen pens separate across %s replay',
    async (kind) => {
      const emulator = new HeadlessEmulator({ cols: 10, rows: 5 })
      try {
        emulator.writeSync('\x1b[1;32;44m>\x1b[?1049h\x1b[0m\x1b[2J\x1b[Hlog\x1b[31m')
        const { scrollbackAnsi, rehydrateSequences, snapshotAnsi, frameRestoreAnsi } =
          emulator.getSnapshot()
        const frame = kind === 'full' ? snapshotAnsi : frameRestoreAnsi
        const restored = await replay(scrollbackAnsi + rehydrateSequences + (frame ?? ''))
        await write(restored, '!')
        expect(cellAt(restored, 0, 3).getFgColor()).toBe(1)
        expect(cellAt(restored, 1, 0).isBgDefault()).toBe(true)
        await write(restored, '\x1b[?1049lX')
        const shell = cellAt(restored, 0, 1)
        expect(shell.getFgColor()).toBe(2)
        expect(shell.getBgColor()).toBe(4)
        expect(shell.isBold()).toBeTruthy()
      } finally {
        emulator.dispose()
      }
    }
  )

  it('keeps selective erase protection on the saved pen alone', async () => {
    const restored = await replayWithSavedCursor('\x1b[1"q\x1b7\x1b[0"q\x1b[3;1H')
    await write(restored, 'L\x1b8S\x1b[?2J')
    expect(cellAt(restored, 0, 0).getChars()).toBe('S')
    expect(cellAt(restored, 2, 0).getChars()).toBe('')
  })

  it.each(['full', 'frame-only'])(
    'clears a stale link before %s alternate screen replay',
    async (kind) => {
      const source = new HeadlessEmulator({ cols: 20, rows: 5 })
      const { terminal: pane } = createTerminal()
      try {
        source.writeSync('\x1b[?1049h\x1b[2;1H\x1b7\x1b[3;1H\x1b[31m')
        const { frameRestoreAnsi, rehydrateSequences, snapshotAnsi } = source.getSnapshot()
        const frame = kind === 'full' ? rehydrateSequences + snapshotAnsi : frameRestoreAnsi
        await write(pane, '\x1b[?1049h\x1b]8;;https://example.test/\x1b\\old')
        await write(pane, `${frame ?? ''}L\x1b8S`)
        const live = cellAt(pane, 2, 0)
        const saved = cellAt(pane, 1, 0)
        expect([live.getChars(), saved.getChars()]).toEqual(['L', 'S'])
        expect(live.isUnderline()).toBeFalsy()
        expect(saved.isUnderline()).toBeFalsy()
      } finally {
        pane.dispose()
        source.dispose()
      }
    }
  )

  it('restores the saved underline without bringing back a closed link', async () => {
    const link = '\x1b]8;;https://example.test/\x1b\\'
    const restored = await replayWithSavedCursor(
      `\x1b[2;1H\x1b[4:3m${link}\x1b7\x1b]8;;\x1b\\\x1b[0m\x1b[3;1H`
    )
    await write(restored, '\x1b8A')
    expect(cellAt(restored, 1, 0).getUnderlineStyle()).toBe(3)
  })

  it('keeps the live color out of a cursor saved with default colors', async () => {
    const restored = await replayWithSavedCursor('\x1b[?7l\x1b7\x1b[3;1H\x1b[41mSTATUS')
    await write(restored, '!\x1b8hello')
    expect(trimmedText(restored).slice(0, 3)).toEqual(['hello', '', 'STATUS!'])
    expect(cellAt(restored, 0, 0).isBgDefault()).toBe(true)
    expect(cellAt(restored, 2, 6).getBgColor()).toBe(1)
  })

  it('keeps the wrap pending on the alternate screen inside a scroll region', async () => {
    const restored = await replayWithSavedCursor(`\x1b[?1049h${HEADER}\x1b[4;8r\x1b[8;1H0123456789`)
    expect(restored.buffer.active.type).toBe('alternate')
    await write(restored, '\r\nburst1')
    expect(trimmedText(restored)).toEqual([
      'HEADER1',
      'HEADER2',
      'HEADER3',
      '',
      '',
      '',
      '0123456789',
      'burst1'
    ])
  })
})

describe('shell reattach wrapping', () => {
  it.each([
    ['a shell reattach reset', POST_REPLAY_REATTACH_RESET],
    ['a confirmed shell reset', CONFIRMED_SHELL_MODE_RESET]
  ])('preserves overflowing shell output after %s and a cursor restore', (_name, reset) => {
    // Why: DECRC restores the wrap mode saved by the reset, so ?7h has to land before that save.
    const source = new HeadlessEmulator({ cols: 10, rows: 4 })
    const restored = new HeadlessEmulator({ cols: 10, rows: 4 })
    try {
      source.writeSync('$ pi\r\n\x1b[?7lcomposer')
      restored.writeSync(`${source.getSnapshot().snapshotAnsi}${reset}\x1b8\r\n0123456789PASS`)
      expect(restored.getVisibleLines()).toEqual(['$ pi', 'composer', '0123456789', 'PASS'])
    } finally {
      restored.dispose()
      source.dispose()
    }
  })
})
