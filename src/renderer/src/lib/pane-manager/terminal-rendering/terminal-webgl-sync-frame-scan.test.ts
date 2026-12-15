// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagedPaneInternal } from '../pane-manager-types'
import { createQueueEntry } from '../terminal-output/pane-terminal-foreground-queue-state'
import { enqueueChunk } from '../terminal-output/pane-terminal-output-queue-chunks'
import { queuedByTerminal } from '../terminal-output/pane-terminal-output-queue-registry'
import { restoreReleasedPaneWebglCanvas } from './terminal-canvas-dpr-repair'
import { isPaneHoldingSynchronizedFrame } from './terminal-webgl-sync-frame-scan'

const disposables: (() => void)[] = []

function createRealPane(openInDom = false): { terminal: Terminal; pane: ManagedPaneInternal } {
  const terminal = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
  let container: HTMLDivElement | null = null
  if (openInDom) {
    container = document.createElement('div')
    document.body.appendChild(container)
    terminal.open(container)
  }
  disposables.push(() => {
    queuedByTerminal.delete(terminal)
    terminal.dispose()
    container?.remove()
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise real xterm Terminal with minimal ManagedPaneInternal wrapper.
  const pane = {
    id: 1,
    terminal,
    webglAddon: {}
  } as unknown as ManagedPaneInternal
  return { terminal, pane }
}

function writeAndWait(terminal: Terminal, data: string | Uint8Array): Promise<void> {
  return new Promise((resolve) => {
    terminal.write(data, resolve)
  })
}

describe('DEC-2026 synchronized-frame detection and post-collapse restore against real xterm', () => {
  beforeEach(() => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: happy-dom has no canvas; xterm only measures text on open().
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      measureText: () => ({ width: 10 })
    } as unknown as CanvasRenderingContext2D)
  })

  afterEach(() => {
    while (disposables.length > 0) {
      disposables.pop()?.()
    }
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('detects split, queued, UTF-8, subparam, BOM, and 32-param-capped DEC-2026 sequences via real xterm parser', async () => {
    // 1. Partial DEC-2026 prefix parsed by real xterm + tail queued in Orca's output queue.
    const { terminal: splitTerm, pane: splitPane } = createRealPane()
    await writeAndWait(splitTerm, '\x1b[?20')
    expect(isPaneHoldingSynchronizedFrame(splitPane)).toBe(false)
    const entry = createQueueEntry(splitTerm, { foreground: false })
    queuedByTerminal.set(splitTerm, entry)
    enqueueChunk(entry, '26h\x1b[2J')
    expect(isPaneHoldingSynchronizedFrame(splitPane)).toBe(true)

    // 2. Partial prefix followed by non-2026 mode (2004h bracketed paste) is not flagged.
    const { terminal: nonSyncTerm, pane: nonSyncPane } = createRealPane()
    await writeAndWait(nonSyncTerm, '\x1b[?20')
    const nonSyncEntry = createQueueEntry(nonSyncTerm, { foreground: false })
    queuedByTerminal.set(nonSyncTerm, nonSyncEntry)
    enqueueChunk(nonSyncEntry, '04h')
    expect(isPaneHoldingSynchronizedFrame(nonSyncPane)).toBe(false)

    // 3. Split across real xterm _writeBuffer entries before parse completes.
    const { terminal: wbTerm, pane: wbPane } = createRealPane()
    wbTerm.write('\x1b[?20')
    wbTerm.write('26h\x1b[2J')
    expect(isPaneHoldingSynchronizedFrame(wbPane)).toBe(true)

    // 4. Split UTF-8 C1 CSI (\xc2 + \x9b?2026h) parsed/queued against real xterm UTF-8 decoder.
    const { terminal: utf8Term, pane: utf8Pane } = createRealPane()
    await writeAndWait(utf8Term, new Uint8Array([0xc2]))
    utf8Term.write(new Uint8Array([0x9b, 0x3f, 0x32, 0x30, 0x32, 0x36, 0x68]))
    expect(isPaneHoldingSynchronizedFrame(utf8Pane)).toBe(true)

    // 5. Subparam split (\x1b[?2026: parsed by real xterm, followed by 1;25h queued).
    const { terminal: subparamTerm, pane: subparamPane } = createRealPane()
    await writeAndWait(subparamTerm, '\x1b[?2026:')
    subparamTerm.write('1;25h')
    expect(isPaneHoldingSynchronizedFrame(subparamPane)).toBe(true)

    // 6. BOM inside param, multi-param, and 32-param limit match real xterm behavior.
    const { terminal: bomTerm, pane: bomPane } = createRealPane()
    bomTerm.write('\x1b[?20\uFEFF26h')
    expect(isPaneHoldingSynchronizedFrame(bomPane)).toBe(true)

    const { terminal: capTerm, pane: capPane } = createRealPane()
    capTerm.write(`\x1b[?${'25;'.repeat(32)}2026h`)
    expect(isPaneHoldingSynchronizedFrame(capPane)).toBe(false)
    await writeAndWait(capTerm, '')
    expect(capTerm.modes.synchronizedOutputMode).toBe(false)
  })

  it('detects DEC-2026 in unparsed suffix while real xterm is paused on an async OSC handler', async () => {
    const { terminal: oscEscTerm, pane: oscEscPane } = createRealPane()
    let releaseOsc: (() => void) | null = null
    oscEscTerm.parser.registerOscHandler(
      999,
      () =>
        new Promise<boolean>((resolve) => {
          releaseOsc = () => resolve(true)
        })
    )
    // Async OSC terminated by 0x1b leaves ESC pending before [?2026h in xterm's real _parseBuffer.
    const writeDone = writeAndWait(oscEscTerm, '\x1b]999;wait\x1b[?2026h')
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(isPaneHoldingSynchronizedFrame(oscEscPane)).toBe(true)
    releaseOsc!()
    await writeDone
    expect(oscEscTerm.modes.synchronizedOutputMode).toBe(true)

    // Large write (>131,072 chars) paused on async OSC with DEC-2026 in the second undecoded block.
    const { terminal: largeTerm, pane: largePane } = createRealPane()
    let releaseLarge: (() => void) | null = null
    largeTerm.parser.registerOscHandler(
      998,
      () =>
        new Promise<boolean>((resolve) => {
          releaseLarge = () => resolve(true)
        })
    )
    const largePayload = `${'\x1b]998;pause\x07'.padEnd(131_072, 'a')}\x1b[?2026h\x1b[2J`
    const largeDone = writeAndWait(largeTerm, largePayload)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(isPaneHoldingSynchronizedFrame(largePane)).toBe(true)
    releaseLarge!()
    await largeDone
    expect(largeTerm.modes.synchronizedOutputMode).toBe(true)
  })

  it('bounds dense CSI fallback scans, conservatively protects uncertain panes, and resolves via deferred verification', async () => {
    const { terminal, pane } = createRealPane()
    const entry = createQueueEntry(terminal, { foreground: false })
    queuedByTerminal.set(terminal, entry)
    // 256 KiB of repeated cursor-show + formatting sequences exceeds the synchronous step cap without blocking.
    const denseCsi = '\x1b[?25h\x1b[31m'.repeat(24_000)
    enqueueChunk(entry, denseCsi)
    expect(entry.queuedSyncUncertainChunks).toBe(1)
    // Conservatively protected while deferred verification has not yet proven the chunk clean.
    expect(isPaneHoldingSynchronizedFrame(pane)).toBe(true)

    // Allow deferred verification slices to complete.
    for (let i = 0; i < 40 && (entry.queuedSyncUncertainChunks ?? 0) > 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    expect(entry.queuedSyncUncertainChunks).toBe(0)
    expect(isPaneHoldingSynchronizedFrame(pane)).toBe(false)

    // Dense CSI ending with a split DEC-2026 prefix across chunks still resolves to open with zero false negatives.
    const { terminal: splitDenseTerm, pane: splitDensePane } = createRealPane()
    const splitEntry = createQueueEntry(splitDenseTerm, { foreground: false })
    queuedByTerminal.set(splitDenseTerm, splitEntry)
    enqueueChunk(splitEntry, `${denseCsi}\x1b[?20`)
    enqueueChunk(splitEntry, '26h')
    expect(isPaneHoldingSynchronizedFrame(splitDensePane)).toBe(true)
    for (let i = 0; i < 40 && (splitEntry.queuedSyncUncertainChunks ?? 0) > 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    expect(splitEntry.queuedSyncOpenChunks).toBe(1)
    expect(isPaneHoldingSynchronizedFrame(splitDensePane)).toBe(true)
  })

  it('holds restore repaint during an active post-collapse DEC-2026 frame until closing sequence or watchdog expiry', async () => {
    const { terminal, pane } = createRealPane(true)
    await writeAndWait(terminal, 'previous coherent content')

    // Simulate a collapsed WebGL canvas whose renderer tracks renderRows calls.
    const renderRowsCalls: {
      start: number
      end: number
      syncActive: boolean
      firstLine: string
    }[] = []
    const canvas = document.createElement('canvas')
    canvas.width = 0
    canvas.height = 0
    type XtermCoreProbe = {
      _core: {
        _renderService: {
          _renderer: {
            value: {
              _canvas?: HTMLCanvasElement
              _devicePixelRatio?: number
              dimensions?: { device?: { canvas?: { width?: number; height?: number } } }
              renderRows: (start: number, end: number) => void
            }
          }
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests wrap the real xterm renderer to observe renderRows calls during DEC-2026 restore.
    const { _core: core } = terminal as unknown as XtermCoreProbe
    const origRenderer = core._renderService._renderer.value
    const origRenderRows = origRenderer.renderRows.bind(origRenderer)
    origRenderer._canvas = canvas
    origRenderer._devicePixelRatio = window.devicePixelRatio
    origRenderer.renderRows = (start: number, end: number) => {
      renderRowsCalls.push({
        start,
        end,
        syncActive: terminal.modes.synchronizedOutputMode,
        firstLine: terminal.buffer.active.getLine(0)?.translateToString(true) ?? ''
      })
      origRenderRows(start, end)
    }

    // Open a NEW DEC-2026 frame and erase the screen AFTER collapse.
    await writeAndWait(terminal, '\x1b[?2026h\x1b[2J\x1b[H')
    expect(terminal.modes.synchronizedOutputMode).toBe(true)
    renderRowsCalls.length = 0

    // Restoring while DEC-2026 is active must reallocate the canvas WITHOUT calling renderRows on the erased buffer.
    restoreReleasedPaneWebglCanvas(pane, { width: 800, height: 600 })
    expect(canvas.width).toBe(800)
    expect(canvas.height).toBe(600)
    expect(renderRowsCalls).toEqual([])

    // Once the synchronized frame draws new content and closes, xterm flushes and renders the complete coherent frame.
    await writeAndWait(terminal, 'coherent replacement frame\x1b[?2026l')
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(renderRowsCalls.length).toBeGreaterThan(0)
    expect(renderRowsCalls.every((call) => call.syncActive === false)).toBe(true)
    expect(renderRowsCalls.at(-1)?.firstLine).toBe('coherent replacement frame')
  })
})
