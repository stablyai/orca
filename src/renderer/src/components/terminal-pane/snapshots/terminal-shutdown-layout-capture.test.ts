import { SerializeAddon } from '@xterm/addon-serialize'
import { Terminal } from '@xterm/headless'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
const plain = labelled('plain log line '.repeat(4))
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

describe('captureTerminalShutdownLayout scrollback byte cap', () => {
  it('keeps a whole-row tail close to the cap when coloured scrollback exceeds it', async () => {
    const buffer = await captureBuffer([[5_040, coloured]], { scrollback: 5_000 })

    expect(oldestKeptRow(buffer, 5_039)).toBeGreaterThan(0)
    expect(utf8Bytes(buffer)).toBeLessThanOrEqual(SESSION_BUFFER_BYTE_CAP)
    expect(utf8Bytes(buffer)).toBeGreaterThan(471_000)
  })

  it('keeps a whole-row tail close to the cap from a deep scrollback', async () => {
    const buffer = await captureBuffer([[50_040, plain]], { scrollback: 50_000 })

    expect(oldestKeptRow(buffer, 50_039)).toBeGreaterThan(0)
    expect(utf8Bytes(buffer)).toBeLessThanOrEqual(SESSION_BUFFER_BYTE_CAP)
    expect(utf8Bytes(buffer)).toBeGreaterThan(471_000)
  })

  it('measures the cap in UTF-8 bytes for multi-byte rows', async () => {
    const buffer = await captureBuffer([[5_040, wide]], { scrollback: 5_000 })

    expect(oldestKeptRow(buffer, 5_039)).toBeGreaterThan(0)
    expect(buffer.length).toBeLessThan(SESSION_BUFFER_BYTE_CAP / 2)
    expect(utf8Bytes(buffer)).toBeLessThanOrEqual(SESSION_BUFFER_BYTE_CAP)
  })

  it('keeps every row of a scrollback that fits', async () => {
    const buffer = await captureBuffer([[5_040, plain]], { scrollback: 5_000 })

    expect(oldestKeptRow(buffer, 5_039)).toBe(0)
  })

  it('keeps every row of a deep scrollback that fits', async () => {
    const buffer = await captureBuffer([[20_040, short]], { scrollback: 20_000 })

    expect(oldestKeptRow(buffer, 20_039)).toBe(0)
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

  it('trims a dense tail above deep sparse history to whole rows within the cap', async () => {
    const buffer = await captureBuffer(
      [
        [15_000, short],
        [5_040, coloured]
      ],
      { scrollback: 20_000 }
    )

    expect(oldestKeptRow(buffer, 20_039)).toBeGreaterThan(15_000)
    expect(utf8Bytes(buffer)).toBeLessThanOrEqual(SESSION_BUFFER_BYTE_CAP)
  })

  it('trims a sparse tail above deep dense history to whole rows within the cap', async () => {
    const buffer = await captureBuffer(
      [
        [14_000, coloured],
        [6_040, short]
      ],
      { scrollback: 20_000 }
    )

    expect(oldestKeptRow(buffer, 20_039)).toBeLessThan(14_000)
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
