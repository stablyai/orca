import { SerializeAddon } from '@xterm/addon-serialize'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { Terminal, type IBuffer } from '@xterm/headless'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { activateOrcaTerminalUnicodeProvider } from '#shared/terminal/appearance/terminal-unicode-provider'
import { captureTerminalShutdownLayout } from './terminal-shutdown-layout-capture'

vi.mock('@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler', () => ({
  flushTerminalOutput: () => {}
}))

const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const SESSION_BUFFER_BYTE_CAP = 512 * 1024

type RowText = (index: number) => string
// Rows are bracketed by their index, so a kept tail shows which rows survived and whether each is whole.
const labelled =
  (body: string): RowText =>
  (index) =>
    `<${index}|${body}|${index}>`
const coloured = labelled('\x1b[32mok\x1b[0m \x1b[36mstep\x1b[0m \x1b[33mwarn\x1b[0m '.repeat(4))
const short = labelled('')
const wide = labelled('界'.repeat(50))
const blank: RowText = () => ''

const terminals: Terminal[] = []

afterEach(() => {
  for (const terminal of terminals.splice(0)) {
    terminal.dispose()
  }
})

/** Writes the segments oldest first and returns the buffer a park or quit would persist for the pane. */
async function captureBuffer(
  segments: [rowCount: number, row: RowText][],
  { scrollback, cols = 120, rows = 40 }: { scrollback: number; cols?: number; rows?: number }
): Promise<string> {
  const terminal = new Terminal({ cols, rows, scrollback, allowProposedApi: true })
  terminals.push(terminal)
  const serializeAddon = new SerializeAddon()
  terminal.loadAddon(serializeAddon)
  const lines: string[] = []
  for (const [rowCount, row] of segments) {
    for (let count = 0; count < rowCount; count += 1) {
      lines.push(row(lines.length))
    }
  }
  await new Promise<void>((resolve) => terminal.write(lines.join('\r\n'), resolve))
  const pane = { id: 1, leafId: LEAF_ID, terminal, serializeAddon }
  const layout = captureTerminalShutdownLayout({
    manager: { getPanes: () => [pane] },
    paneTransports: new Map(),
    existingLayout: {
      root: { type: 'leaf', leafId: LEAF_ID },
      activeLeafId: LEAF_ID,
      expandedLeafId: null,
      buffersByLeafId: { [LEAF_ID]: 'prior buffer' }
    }
  })
  return layout.buffersByLeafId?.[LEAF_ID] ?? ''
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length
}

/** Index of the oldest kept row, after checking that the kept rows are whole and run unbroken to `lastRow`. */
function oldestKeptRow(buffer: string, lastRow: number): number {
  const opened = Array.from(buffer.matchAll(/<(\d+)\|/g), (match) => Number(match[1]))
  const closed = Array.from(buffer.matchAll(/\|(\d+)>/g), (match) => Number(match[1]))
  expect(closed).toEqual(opened)
  expect(opened).toEqual(Array.from(opened, (_, offset) => lastRow - opened.length + 1 + offset))
  return opened[0]
}

async function restoreAtWidth(
  input: string,
  cols: number,
  rows = 4,
  sourceCols = 5
): Promise<{ lines: string[]; active: IBuffer }> {
  const saved = await captureBuffer([[1, () => input]], { cols: sourceCols, rows, scrollback: 100 })
  const restored = new Terminal({ cols, rows, allowProposedApi: true })
  terminals.push(restored)
  restored.loadAddon(new Unicode11Addon())
  activateOrcaTerminalUnicodeProvider(restored)
  await new Promise<void>((resolve) => restored.write(saved, resolve))
  const { active } = restored.buffer
  const lines = Array.from(
    { length: rows },
    (_, row) => active.getLine(row)?.translateToString(true) ?? ''
  )
  return { lines, active }
}

describe('captureTerminalShutdownLayout at a pending wrap', () => {
  it.each([
    { cols: 4, lines: ['ABCD', 'E', '1234', '5'] },
    { cols: 6, lines: ['ABCDE', '12345', '', ''] }
  ])(
    'restores both full lines without repainting the edge at $cols columns',
    async ({ cols, lines }) => {
      expect((await restoreAtWidth('\x1b[2;1H12345\x1b[HABCDE', cols)).lines).toEqual(lines)
    }
  )

  it.each([
    { input: '\x1b[3;1HAB\x1b[44m漢\x1b[m\x1b[3;4H\x1b[@\x1b[H', cols: 2, text: 'AB' },
    { input: '\x1b[2;1H1234\x1b[HABCDE', cols: 4, text: 'ABCDE1234' },
    { input: '\x1b[3;1H12345\x1b[Hx\u200d\r\nABCDE', cols: 6, text: 'x\u200dABCDE12345' },
    { input: '\x1b[2;1H123\x1b[HABC界', cols: 4, text: 'ABC界123' },
    { input: '\x1b[2;1H1234567\x1b[HABCDE', cols: 6, text: 'ABCDE1234567' },
    { input: '\x1b[2;1H1\x1b[2;4H2\x1b[HABCDE', cols: 4, text: 'ABCDE12' },
    { input: '\x1b[?1049h\x1b[2;1HVWXYZ\r\n12345\x1b[H╭───╮', cols: 6, text: '╭───╮VWXYZ12345' }
  ])('keeps $text across a change to $cols columns', async ({ input, cols, text }) => {
    const { lines } = await restoreAtWidth(input, cols)
    expect(lines.join('').replaceAll(' ', '')).toBe(text)
  })

  it('does not duplicate a digit below a joiner at a wrap boundary', async () => {
    const { lines } = await restoreAtWidth(
      '\x1b[4;1HKKKKKK\x1b[Hxxxxx\u200d\x1b[mbc\x1b[3;1H01234',
      8,
      6
    )
    expect(lines.slice(0, 3)).toEqual(['xxxxx\u200dbc', '01234', 'KKKKKK'])
  })

  it('does not duplicate the right edge above a detached wide-character half', async () => {
    const input = '\x1b[3;1H9ab\x1b[44m漢\x1b[m\x1b[3;5H\x1b[@\x1b[H0123456789'
    const { lines } = await restoreAtWidth(input, 8, 6, 10)
    expect(lines.slice(0, 2)).toEqual(['01234567', '89'])
  })

  it('preserves the last digit above a nearly full padding row when narrowing', async () => {
    const input = `\x1b[2;1H${'b'.repeat(99)}7\x1b[3;1H${' '.repeat(99)}\x1b[H${'a'.repeat(99)}E`
    const { lines } = await restoreAtWidth(input, 80, 6, 100)
    expect(lines[3]).toBe('bbbbbbbbbbbbbbbbbbb7')
  })

  it('keeps the edge when forcing a wrap erases the end of its own row', async () => {
    const { lines } = await restoreAtWidth(
      '123456\r\n12345\x1b[2;1H\x1b[X\x1b[H\x1b[41mABCDE\x1b[m',
      3
    )
    expect(lines.slice(0, 2).join('').replaceAll(' ', '')).toBe('ABCDE')
  })

  it('keeps the edge when forcing a wrap on the next row erases upwards', async () => {
    const { lines } = await restoreAtWidth(
      '\x1b[2;1H12345678\x1b[2;1H\x1b[2K\x1b[4;1Hx\x1b[HABCDE',
      6
    )
    expect(lines[0]).toBe('ABCDE')
  })

  it.each([
    { input: '\x1b[4;1H111112\x1b[H\x1b[44mabcdeX\x1b[K\x1b[0m\x1b[3;1HqrstX', text: 'abcdeX' },
    { input: '\x1b[4;1H111112\x1b[Habcdef\x1b[m\u0301\x1b[3;1Hqrstf\u0301', text: 'abcdef\u0301' }
  ])(
    'keeps $text above the cursor when wider replay joins the rows below it',
    async ({ input, text }) => {
      const { lines } = await restoreAtWidth(input, 6, 6)
      expect(lines[0]).toBe(text)
    }
  )

  it('keeps a matching character that repairs an erase farther down the screen', async () => {
    const { lines } = await restoreAtWidth(
      '\x1b[3;1HABCDExyz12\x1b[3;4H\x1b[2X\x1b[5;1Habcde\x1b[H1234C',
      3,
      8
    )
    expect(lines.join('')).toBe('1234CABCxyz12abcde')
  })

  it('keeps the separately painted edge when replay joins the preceding cells', async () => {
    const { active } = await restoreAtWidth('\x1b[2;1Hx\x1b[HQQQa\u200d\x1b[mê', 5)
    expect(active.getLine(0)?.getCell(4)?.getChars()).toBe('ê')
  })

  it('keeps a standalone accent replayed at the new margin', async () => {
    const { active } = await restoreAtWidth(
      '\x1b[2;1HABC\x1b[m\u0301D\x1b[3;1Hab\x1b[HQQQXC\u0301',
      3,
      8
    )
    expect(active.getLine(2)?.getCell(2)?.getChars()).toBe('C\u0301')
  })
})

describe('captureTerminalShutdownLayout scrollback byte cap', () => {
  it('keeps a whole-row tail close to the cap when coloured scrollback exceeds it', async () => {
    const buffer = await captureBuffer([[5_040, coloured]], { scrollback: 5_000 })

    expect(oldestKeptRow(buffer, 5_039)).toBeGreaterThan(0)
    expect(utf8Bytes(buffer)).toBeLessThanOrEqual(SESSION_BUFFER_BYTE_CAP)
    expect(utf8Bytes(buffer)).toBeGreaterThan(471_000)
  })

  it('measures the cap in UTF-8 bytes for multi-byte rows', async () => {
    const buffer = await captureBuffer([[5_040, wide]], { scrollback: 5_000 })

    expect(oldestKeptRow(buffer, 5_039)).toBeGreaterThan(0)
    expect(buffer.length).toBeLessThan(SESSION_BUFFER_BYTE_CAP / 2)
    expect(utf8Bytes(buffer)).toBeLessThanOrEqual(SESSION_BUFFER_BYTE_CAP)
  })

  it('keeps every row when a dense tail above deep blank history still fits', async () => {
    const buffer = await captureBuffer(
      [
        [1, short],
        [14_000, blank],
        [2_700, coloured]
      ],
      { scrollback: 20_000 }
    )

    expect(buffer).toContain('<0||0>')
    expect(utf8Bytes(buffer)).toBeGreaterThan(471_000)
    expect(utf8Bytes(buffer)).toBeLessThanOrEqual(SESSION_BUFFER_BYTE_CAP)
  })

  it('trims a dense tail above deep sparse history to whole rows close to the cap', async () => {
    const denseRow = labelled(
      '\x1b[38;2;200;100;50mA\x1b[38;2;50;100;200mB\x1b[38;2;10;200;10mC'.repeat(24)
    )
    const buffer = await captureBuffer(
      [
        [15_500, blank],
        [540, denseRow]
      ],
      { scrollback: 16_000 }
    )

    expect(oldestKeptRow(buffer, 16_039)).toBeGreaterThan(15_500)
    expect(utf8Bytes(buffer)).toBeGreaterThan(450_000)
    expect(utf8Bytes(buffer)).toBeLessThanOrEqual(SESSION_BUFFER_BYTE_CAP)
  })

  it('keeps the prior buffer when the visible rows alone exceed the cap', async () => {
    const everyCellRecoloured: RowText = (index) =>
      Array.from(
        { length: 399 },
        (_, column) => `\x1b[38;2;${column % 256};${index % 256};7m#`
      ).join('')

    const buffer = await captureBuffer([[400, everyCellRecoloured]], {
      scrollback: 5_000,
      cols: 400,
      rows: 130
    })

    expect(buffer).toBe('prior buffer')
  })
})
