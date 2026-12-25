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

const THREE_ROOT: TerminalLayoutSnapshot['root'] = {
  type: 'split',
  direction: 'vertical',
  first: { type: 'leaf', leafId: LEAF_ID },
  second: {
    type: 'split',
    direction: 'vertical',
    first: { type: 'leaf', leafId: LEAF_ID_2 },
    second: { type: 'leaf', leafId: LEAF_ID_3 }
  }
}

describe('captureTerminalShutdownLayoutYielding', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('still returns scrollback for a remote pane', async () => {
    const { captureTerminalShutdownLayoutYielding } = await import('./terminal-shutdown-layout-capture')
    const pane = {
      id: 1,
      leafId: LEAF_ID,
      terminal: mockTerminal(1_000),
      serializeAddon: { serialize: vi.fn(() => 'remote-scrollback') }
    }

    const layout = await captureTerminalShutdownLayoutYielding({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the capture reads only the mocked pane fields.
      manager: { getPanes: () => [pane] } as never,
      paneTransports: new Map([[1, { getPtyId: () => 'pty-remote' }]]),
      existingLayout: SINGLE_PANE_LAYOUT
    })

    expect(layout.buffersByLeafId).toEqual({
      [LEAF_ID]: `remote-scrollback${CURSOR_HOME}`
    })
    expect(layout.ptyIdsByLeafId).toEqual({ [LEAF_ID]: 'pty-remote' })
  })

  it('awaits between panes rather than serializing the whole split on one stack', async () => {
    vi.useFakeTimers()
    const { captureTerminalShutdownLayoutYielding } = await import('./terminal-shutdown-layout-capture')
    const firstSerialize = vi.fn(() => 'first-scrollback')
    const secondSerialize = vi.fn(() => 'second-scrollback')
    const firstPane = {
      id: 1,
      leafId: LEAF_ID,
      terminal: mockTerminal(1_000),
      serializeAddon: { serialize: firstSerialize }
    }
    const secondPane = {
      id: 2,
      leafId: LEAF_ID_2,
      terminal: mockTerminal(1_000),
      serializeAddon: { serialize: secondSerialize }
    }

    const pending = captureTerminalShutdownLayoutYielding({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the capture reads only the mocked pane fields.
      manager: { getPanes: () => [firstPane, secondPane] } as never,
      paneTransports: new Map(),
      existingLayout: { root: SPLIT_ROOT, activeLeafId: LEAF_ID, expandedLeafId: null }
    })

    expect(firstSerialize).toHaveBeenCalled()
    expect(secondSerialize).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(0)
    const layout = await pending

    expect(secondSerialize).toHaveBeenCalled()
    expect(layout.buffersByLeafId).toEqual({
      [LEAF_ID]: `first-scrollback${CURSOR_HOME}`,
      [LEAF_ID_2]: `second-scrollback${CURSOR_HOME}`
    })
  })

  it('skips a pane that unmounts mid-loop and still serializes remaining mounted panes', async () => {
    const { captureTerminalShutdownLayoutYielding } = await import('./terminal-shutdown-layout-capture')
    const firstSerialize = vi.fn(() => 'first-scrollback')
    const secondSerialize = vi.fn(() => 'second-scrollback')
    const thirdSerialize = vi.fn(() => 'third-scrollback')
    const firstPane = {
      id: 1,
      leafId: LEAF_ID,
      terminal: mockTerminal(1_000),
      serializeAddon: { serialize: firstSerialize }
    }
    const secondPane = {
      id: 2,
      leafId: LEAF_ID_2,
      terminal: mockTerminal(1_000),
      serializeAddon: { serialize: secondSerialize }
    }
    const thirdPane = {
      id: 3,
      leafId: LEAF_ID_3,
      terminal: mockTerminal(1_000),
      serializeAddon: { serialize: thirdSerialize }
    }
    let panes = [firstPane, secondPane, thirdPane]
    const manager = { getPanes: () => panes }

    const pending = captureTerminalShutdownLayoutYielding({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the capture reads only the mocked pane fields.
      manager: manager as never,
      paneTransports: new Map(),
      existingLayout: { root: THREE_ROOT, activeLeafId: LEAF_ID, expandedLeafId: null }
    })

    expect(firstSerialize).toHaveBeenCalled()
    expect(secondSerialize).not.toHaveBeenCalled()
    expect(thirdSerialize).not.toHaveBeenCalled()

    panes = [firstPane, thirdPane]
    const layout = await pending

    expect(secondSerialize).not.toHaveBeenCalled()
    expect(thirdSerialize).toHaveBeenCalled()
    expect(layout.buffersByLeafId).toEqual({
      [LEAF_ID]: `first-scrollback${CURSOR_HOME}`,
      [LEAF_ID_3]: `third-scrollback${CURSOR_HOME}`
    })
  })

  it('re-reads existingLayout after the yield so a concurrent pty-binding clear is not restored', async () => {
    vi.useFakeTimers()
    const { captureTerminalShutdownLayoutYielding } =
      await import('./terminal-shutdown-layout-capture')
    const firstPane = {
      id: 1,
      leafId: LEAF_ID,
      terminal: mockTerminal(1_000),
      serializeAddon: { serialize: vi.fn(() => 'first-scrollback') }
    }
    const secondPane = {
      id: 2,
      leafId: LEAF_ID_2,
      terminal: mockTerminal(1_000),
      serializeAddon: { serialize: vi.fn(() => 'second-scrollback') }
    }
    let existingLayout: TerminalLayoutSnapshot = {
      root: SPLIT_ROOT,
      activeLeafId: LEAF_ID,
      expandedLeafId: null,
      ptyIdsByLeafId: { [LEAF_ID]: 'pty-stale', [LEAF_ID_2]: 'pty-2' },
      buffersByLeafId: { [LEAF_ID]: 'old-first', [LEAF_ID_2]: 'old-second' }
    }

    const pending = captureTerminalShutdownLayoutYielding({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the capture reads only the mocked pane fields.
      manager: { getPanes: () => [firstPane, secondPane] } as never,
      paneTransports: new Map([
        [1, { getPtyId: () => null }],
        [2, { getPtyId: () => 'pty-2' }]
      ]),
      existingLayout,
      readExistingLayout: () => existingLayout
    })

    existingLayout = {
      ...existingLayout,
      ptyIdsByLeafId: { [LEAF_ID_2]: 'pty-2' }
    }
    await vi.advanceTimersByTimeAsync(0)
    const layout = await pending

    expect(layout.ptyIdsByLeafId).toEqual({ [LEAF_ID_2]: 'pty-2' })
  })

  it('does not restore a leaf cleared during the yield from the pre-yield serialize', async () => {
    vi.useFakeTimers()
    const { captureTerminalShutdownLayoutYielding } =
      await import('./terminal-shutdown-layout-capture')
    const firstPane = {
      id: 1,
      leafId: LEAF_ID,
      terminal: mockTerminal(1_000),
      serializeAddon: { serialize: vi.fn(() => 'first-scrollback') }
    }
    const secondPane = {
      id: 2,
      leafId: LEAF_ID_2,
      terminal: mockTerminal(1_000),
      serializeAddon: { serialize: vi.fn(() => 'second-scrollback') }
    }
    const clearedScrollbackLeafIds = new Set<string>()

    const pending = captureTerminalShutdownLayoutYielding({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the capture reads only the mocked pane fields.
      manager: { getPanes: () => [firstPane, secondPane] } as never,
      paneTransports: new Map(),
      existingLayout: {
        root: SPLIT_ROOT,
        activeLeafId: LEAF_ID,
        expandedLeafId: null,
        buffersByLeafId: { [LEAF_ID]: 'previous-first' }
      },
      clearedScrollbackLeafIds
    })

    clearedScrollbackLeafIds.add(LEAF_ID)
    await vi.advanceTimersByTimeAsync(0)
    const layout = await pending

    expect(layout.buffersByLeafId).toEqual({
      [LEAF_ID_2]: `second-scrollback${CURSOR_HOME}`
    })
  })
})
