import { SerializeAddon } from '@xterm/addon-serialize'
import { Terminal } from '@xterm/headless'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { captureTerminalShutdownLayout } from './terminal-shutdown-layout-capture'

// Guards the cold-park capture stall: parking a remote tab serialized each pane's whole scrollback five times on the renderer main thread to keep a 512 KB tail.
vi.mock('@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler', () => ({
  flushTerminalOutput: () => {}
}))

const LEAF_ID = '11111111-1111-4111-8111-111111111111'
// About 150 serialized bytes per row, so 3,500 rows already exceed the 512 KB session cap.
const COLOURED_ROW = '\x1b[32mok\x1b[0m \x1b[36mstep\x1b[0m \x1b[33mwarn\x1b[0m '.repeat(4)
const PLAIN_ROW = 'plain log line '.repeat(4)

const terminals: Terminal[] = []

afterEach(() => {
  for (const terminal of terminals.splice(0)) {
    terminal.dispose()
  }
})

/** Captures one pane holding `rowCount` rows and returns the scrollback rows each serialize pass asked for. */
async function captureScrollbackRequests(
  scrollback: number,
  rowCount: number,
  row: string
): Promise<number[]> {
  const terminal = new Terminal({ cols: 120, rows: 40, scrollback, allowProposedApi: true })
  terminals.push(terminal)
  const addon = new SerializeAddon()
  terminal.loadAddon(addon)
  const lines = Array.from({ length: rowCount }, (_, index) => `${row}${index}`)
  await new Promise<void>((resolve) => terminal.write(lines.join('\r\n'), resolve))

  const requests: number[] = []
  const serializeAddon = {
    serialize: (options?: { scrollback?: number }) => {
      requests.push(options?.scrollback ?? -1)
      return addon.serialize(options)
    }
  }
  const pane = { id: 1, leafId: LEAF_ID, terminal, serializeAddon }
  const layout = captureTerminalShutdownLayout({
    manager: { getPanes: () => [pane] } as unknown as Parameters<
      typeof captureTerminalShutdownLayout
    >[0]['manager'],
    paneTransports: new Map(),
    existingLayout: {
      root: { type: 'leaf', leafId: LEAF_ID },
      activeLeafId: LEAF_ID,
      expandedLeafId: null
    }
  })
  expect(layout.buffersByLeafId?.[LEAF_ID]).toContain(`${rowCount - 1}`)
  return requests
}

describe('terminal shutdown capture serialize passes', () => {
  it('trims a full over-cap scrollback in one extra pass', async () => {
    const requests = await captureScrollbackRequests(5_000, 5_040, COLOURED_ROW)

    expect(requests).toHaveLength(2)
    expect(requests[0]).toBe(5_000)
  })

  it('never serializes a deep over-cap scrollback whole', async () => {
    const requests = await captureScrollbackRequests(50_000, 50_040, COLOURED_ROW)

    expect(requests).toHaveLength(2)
    expect(Math.max(...requests)).toBe(4_096)
  })

  it('probes only rows that exist when the scrollback is partly filled', async () => {
    const requests = await captureScrollbackRequests(50_000, 8_040, COLOURED_ROW)

    expect(requests).toHaveLength(2)
    expect(requests[1]).toBeLessThan(8_000)
  })

  it('serializes a scrollback that fits exactly once', async () => {
    const requests = await captureScrollbackRequests(5_000, 5_040, PLAIN_ROW)

    expect(requests).toEqual([5_000])
  })
})
