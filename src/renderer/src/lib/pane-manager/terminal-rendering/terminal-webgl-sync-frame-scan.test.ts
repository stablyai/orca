// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagedPaneInternal } from '../pane-manager-types'
import { createQueueEntry } from '../terminal-output/pane-terminal-foreground-queue-state'
import { enqueueChunk, takeQueuedChunk } from '../terminal-output/pane-terminal-output-queue-chunks'
import {
  discardTerminalOutput,
  queuedByTerminal
} from '../terminal-output/pane-terminal-output-queue-registry'
import { restoreReleasedPaneWebglCanvas } from './terminal-canvas-dpr-repair'
import {
  captureCoherentViewportSnapshot,
  clearCoherentViewportSnapshot
} from './terminal-webgl-coherent-viewport-snapshot'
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
    clearCoherentViewportSnapshot(terminal)
    discardTerminalOutput(terminal)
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

async function flushDeferredSlices(condition: () => boolean, maxTicks = 60): Promise<void> {
  await vi.waitFor(
    () => {
      expect(condition()).toBe(false)
    },
    { timeout: maxTicks * 50, interval: 5 }
  )
}

function registerAsyncPauseOsc(
  terminal: Terminal,
  oscId: number
): { paused: Promise<void>; release: () => void } {
  let resolvePaused!: () => void
  let resolveHandler!: (handled: boolean) => void
  const paused = new Promise<void>((resolve) => {
    resolvePaused = resolve
  })
  terminal.parser.registerOscHandler(oscId, () => {
    resolvePaused()
    return new Promise<boolean>((resolve) => {
      resolveHandler = resolve
    })
  })
  return { paused, release: () => resolveHandler(true) }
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

  it('detects split, queued, reused-buffer, UTF-8 carry, subparam, BOM, and 32-param-capped DEC-2026 sequences via real xterm parser', async () => {
    // 1. Partial DEC-2026 prefix parsed by real xterm + tail queued in Orca's output queue.
    const { terminal: splitTerm, pane: splitPane } = createRealPane()
    await writeAndWait(splitTerm, '\x1b[?20')
    expect(isPaneHoldingSynchronizedFrame(splitPane)).toBe(false)
    const entry = createQueueEntry(splitTerm, { foreground: false })
    queuedByTerminal.set(splitTerm, entry)
    enqueueChunk(entry, '26h\x1b[2J')
    expect(isPaneHoldingSynchronizedFrame(splitPane)).toBe(true)

    // 2. Partial prefix followed by non-2026 mode (2004h) is not flagged.
    const { terminal: nonSyncTerm, pane: nonSyncPane } = createRealPane()
    await writeAndWait(nonSyncTerm, '\x1b[?20')
    const nonSyncEntry = createQueueEntry(nonSyncTerm, { foreground: false })
    queuedByTerminal.set(nonSyncTerm, nonSyncEntry)
    enqueueChunk(nonSyncEntry, '04h')
    expect(isPaneHoldingSynchronizedFrame(nonSyncPane)).toBe(false)

    // 3. Finding #5: xterm reuses emptied _writeBuffer array at offset 0 after a plain write drains.
    const { terminal: reuseTerm, pane: reusePane } = createRealPane()
    reuseTerm.write('plain')
    expect(isPaneHoldingSynchronizedFrame(reusePane)).toBe(false)
    await writeAndWait(reuseTerm, '')
    reuseTerm.write('\x1b[?2026h\x1b[2J')
    expect(isPaneHoldingSynchronizedFrame(reusePane)).toBe(true)

    // 4. Finding #5: cached 0xC2 followed by appended 0x9B ?2026h preserves UTF-8 decoder carry.
    const { terminal: utf8CarryTerm, pane: utf8CarryPane } = createRealPane()
    utf8CarryTerm.write(new Uint8Array([0xc2]))
    expect(isPaneHoldingSynchronizedFrame(utf8CarryPane)).toBe(false)
    utf8CarryTerm.write(new Uint8Array([0x9b, 0x3f, 0x32, 0x30, 0x32, 0x36, 0x68]))
    expect(isPaneHoldingSynchronizedFrame(utf8CarryPane)).toBe(true)

    // 5. Subparam split (\x1b[?2026: parsed by real xterm, followed by 1;25h queued).
    const { terminal: subparamTerm, pane: subparamPane } = createRealPane()
    await writeAndWait(subparamTerm, '\x1b[?2026:')
    subparamTerm.write('1;25h')
    expect(isPaneHoldingSynchronizedFrame(subparamPane)).toBe(true)

    // 6. BOM inside param and 32-param limit match real xterm behavior.
    const { terminal: bomTerm, pane: bomPane } = createRealPane()
    bomTerm.write('\x1b[?20\uFEFF26h')
    expect(isPaneHoldingSynchronizedFrame(bomPane)).toBe(true)

    const { terminal: capTerm, pane: capPane } = createRealPane()
    capTerm.write(`\x1b[?${'25;'.repeat(32)}2026h`)
    expect(isPaneHoldingSynchronizedFrame(capPane)).toBe(false)
    await writeAndWait(capTerm, '')
    expect(capTerm.modes.synchronizedOutputMode).toBe(false)
  })

  it('detects DEC-2026 during async OSC pause and resolves marker-free large-write controls to false', async () => {
    const { terminal: oscEscTerm, pane: oscEscPane } = createRealPane()
    const oscEsc = registerAsyncPauseOsc(oscEscTerm, 999)
    const writeDone = writeAndWait(oscEscTerm, '\x1b]999;wait\x1b[?2026h')
    await oscEsc.paused
    expect(isPaneHoldingSynchronizedFrame(oscEscPane)).toBe(true)
    oscEsc.release()
    await writeDone
    expect(oscEscTerm.modes.synchronizedOutputMode).toBe(true)

    // Finding #11: Large write (>131,072 chars) paused on async OSC with opener -> true, AND marker-free control -> false.
    const { terminal: largeTerm, pane: largePane } = createRealPane()
    const largeOsc = registerAsyncPauseOsc(largeTerm, 998)
    const largeWithOpener = `${'\x1b]998;pause\x07'.padEnd(131_072, 'a')}\x1b[?2026h\x1b[2J`
    const largeDone = writeAndWait(largeTerm, largeWithOpener)
    await largeOsc.paused
    expect(isPaneHoldingSynchronizedFrame(largePane)).toBe(true)
    largeOsc.release()
    await largeDone
    expect(largeTerm.modes.synchronizedOutputMode).toBe(true)

    const { terminal: controlTerm, pane: controlPane } = createRealPane()
    const controlOsc = registerAsyncPauseOsc(controlTerm, 997)
    const largeMarkerFree = `${'\x1b]997;pause\x07'.padEnd(131_072, 'a')}plain tail without sync`
    const controlDone = writeAndWait(controlTerm, largeMarkerFree)
    await controlOsc.paused
    expect(isPaneHoldingSynchronizedFrame(controlPane)).toBe(false)
    controlOsc.release()
    await controlDone
    expect(controlTerm.modes.synchronizedOutputMode).toBe(false)
  })

  it('propagates split residual boundaries, verifies dense CSI boundaries across slices, and cancels deferred timers on discard', async () => {
    // Finding #7: Open + close + 25k chars + ESC[?20 followed by 26h keeps protection after one 16 KiB drain.
    const { terminal: splitDrainTerm, pane: splitDrainPane } = createRealPane()
    const splitDrainEntry = createQueueEntry(splitDrainTerm, { foreground: false })
    queuedByTerminal.set(splitDrainTerm, splitDrainEntry)
    enqueueChunk(splitDrainEntry, `\x1b[?2026h\x1b[?2026l${'a'.repeat(25_000)}\x1b[?20`)
    enqueueChunk(splitDrainEntry, '26h')
    takeQueuedChunk(splitDrainEntry, 16_384)
    expect(isPaneHoldingSynchronizedFrame(splitDrainPane)).toBe(true)

    // Finding #8: 600 cursor-shows ending in ESC[?20 followed by 5,000 NULs + 26h still resolves to open.
    const { terminal: nulTerm, pane: nulPane } = createRealPane()
    const nulEntry = createQueueEntry(nulTerm, { foreground: false })
    queuedByTerminal.set(nulTerm, nulEntry)
    enqueueChunk(nulEntry, `${'\x1b[?25h'.repeat(600)}\x1b[?20`)
    enqueueChunk(nulEntry, `${'\0'.repeat(5_000)}26h`)
    expect(isPaneHoldingSynchronizedFrame(nulPane)).toBe(true)
    await flushDeferredSlices(() => (nulEntry.queuedSyncUncertainChunks ?? 0) > 0)
    expect(nulEntry.queuedSyncOpenChunks).toBe(1)
    expect(isPaneHoldingSynchronizedFrame(nulPane)).toBe(true)

    // Finding #8: Verified tail published BEFORE clearing uncertainty so a later 26h chunk inherits ESC[?20.
    const { terminal: tailTerm, pane: tailPane } = createRealPane()
    const tailEntry = createQueueEntry(tailTerm, { foreground: false })
    queuedByTerminal.set(tailTerm, tailEntry)
    enqueueChunk(tailEntry, `${'\x1b[?25h'.repeat(600)}\x1b[?20`)
    expect(isPaneHoldingSynchronizedFrame(tailPane)).toBe(true)
    await flushDeferredSlices(() => (tailEntry.queuedSyncUncertainChunks ?? 0) > 0)
    enqueueChunk(tailEntry, '26h')
    expect(isPaneHoldingSynchronizedFrame(tailPane)).toBe(true)

    // Finding #9: Discarding a queue cancels pending deferred verification timers immediately.
    vi.useFakeTimers()
    const { terminal: discardTerm, pane: discardPane } = createRealPane()
    const discardEntry = createQueueEntry(discardTerm, { foreground: false })
    queuedByTerminal.set(discardTerm, discardEntry)
    enqueueChunk(discardEntry, '\x1b[?25h\x1b[31m'.repeat(24_000))
    expect(isPaneHoldingSynchronizedFrame(discardPane)).toBe(true)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    const initialUncertain = discardEntry.queuedSyncUncertainChunks
    discardTerminalOutput(discardTerm)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(100)
    expect(discardEntry.queuedSyncUncertainChunks).toBe(initialUncertain)
    vi.useRealTimers()

    // Finding #10: Metered backward ignores & cross-item UTF-8 budget protect conservatively without blocking.
    const { terminal: utf8FloodTerm, pane: utf8FloodPane } = createRealPane()
    const bigBytes = new Uint8Array(40_000).fill(0x61)
    utf8FloodTerm.write(bigBytes)
    utf8FloodTerm.write(bigBytes)
    expect(isPaneHoldingSynchronizedFrame(utf8FloodPane)).toBe(true)
    await flushDeferredSlices(() => isPaneHoldingSynchronizedFrame(utf8FloodPane))
    expect(isPaneHoldingSynchronizedFrame(utf8FloodPane)).toBe(false)
  })

  it('preserves coherent viewport snapshot across 0x0 release and presents synchronously on DEC-2026 close or timeout even when rAF is withheld', async () => {
    const { terminal, pane } = createRealPane(true)
    await writeAndWait(terminal, 'previous coherent content')

    // Capture bounded coherent viewport snapshot as collapseBacking() does before zeroing canvas.
    captureCoherentViewportSnapshot(terminal)

    // Withhold requestAnimationFrame completely to verify synchronous completion independent of rAF.
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1)

    const renderRowsCalls: {
      start: number
      end: number
      syncActive: boolean
      firstLine: string
    }[] = []
    const screen = document.createElement('div')
    const canvas = document.createElement('canvas')
    canvas.width = 0
    canvas.height = 0
    screen.appendChild(canvas)
    document.body.appendChild(screen)
    disposables.push(() => screen.remove())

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

    // Restoring displays the cached coherent viewport overlay WITHOUT calling renderRows on the erased buffer.
    restoreReleasedPaneWebglCanvas(pane, { width: 800, height: 600 })
    expect(canvas.width).toBe(800)
    expect(canvas.height).toBe(600)
    expect(renderRowsCalls).toEqual([])
    const overlay = screen.querySelector('[data-orca-coherent-viewport-snapshot="true"]')
    expect(overlay?.textContent).toContain('previous coherent content')

    // Closing DEC-2026 removes the overlay and synchronously paints the complete frame even with rAF withheld.
    await writeAndWait(terminal, 'coherent replacement frame\x1b[?2026l')
    expect(screen.querySelector('[data-orca-coherent-viewport-snapshot="true"]')).toBeNull()
    expect(renderRowsCalls.length).toBeGreaterThan(0)
    expect(renderRowsCalls.every((call) => call.syncActive === false)).toBe(true)
    expect(renderRowsCalls.at(-1)?.firstLine).toBe('coherent replacement frame')

    // Watchdog fallback: if a post-collapse DEC-2026 frame never closes while rAF is withheld, the timeout paints synchronously.
    vi.useFakeTimers()
    captureCoherentViewportSnapshot(terminal)
    terminal.write('\x1b[?2026h\x1b[2J\x1b[Hfallback frame')
    await vi.advanceTimersByTimeAsync(10)
    renderRowsCalls.length = 0
    canvas.width = 0
    canvas.height = 0
    restoreReleasedPaneWebglCanvas(pane, { width: 800, height: 600 })
    expect(renderRowsCalls).toEqual([])
    expect(screen.querySelector('[data-orca-coherent-viewport-snapshot="true"]')).not.toBeNull()
    await vi.advanceTimersByTimeAsync(1_100)
    expect(screen.querySelector('[data-orca-coherent-viewport-snapshot="true"]')).toBeNull()
    expect(renderRowsCalls.length).toBeGreaterThan(0)
    expect(renderRowsCalls.at(-1)?.firstLine).toBe('fallback frame')
  })
})
