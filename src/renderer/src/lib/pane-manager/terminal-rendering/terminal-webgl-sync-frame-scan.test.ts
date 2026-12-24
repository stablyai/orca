// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagedPaneInternal } from '../pane-manager-types'
import { createQueueEntry } from '../terminal-output/pane-terminal-foreground-queue-state'
import { enqueueChunk } from '../terminal-output/pane-terminal-output-queue-chunks'
import {
  discardTerminalOutput,
  queuedByTerminal
} from '../terminal-output/pane-terminal-output-queue-registry'
import {
  repairPaneWebglCanvasDpr,
  restoreReleasedPaneWebglCanvas
} from './terminal-canvas-dpr-repair'
import {
  HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS,
  releaseWebglCanvasBackingWhileHidden,
  setWebglChatCoverOccluded,
  setWebglPaneSuspended,
  stopReleasingWebglCanvasBacking
} from './terminal-webgl-hidden-canvas-release'
import { presentPaneViewport } from './pane-viewport-present'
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
    discardTerminalOutput(terminal)
    terminal.dispose()
    container?.remove()
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise real xterm Terminal with minimal ManagedPaneInternal wrapper.
  const pane = {
    id: 1,
    container,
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

type XtermCoreProbe = {
  _core: {
    _renderService: {
      _isPaused?: boolean
      _needsFullRefresh?: boolean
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

describe('O(1) DEC-2026 protection, deferred collapse, and post-collapse restore against real xterm', () => {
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

  it('reports O(1) sync protection for active DEC-2026, queued output, and paused xterm write buffers', async () => {
    const { terminal, pane } = createRealPane()
    expect(isPaneHoldingSynchronizedFrame(pane)).toBe(false)

    // Active DEC-2026 latched in xterm modes.
    await writeAndWait(terminal, '\x1b[?2026h\x1b[2J')
    expect(isPaneHoldingSynchronizedFrame(pane)).toBe(true)
    await writeAndWait(terminal, 'settled\x1b[?2026l')
    expect(isPaneHoldingSynchronizedFrame(pane)).toBe(false)

    // Pending output in Orca's output queue.
    const entry = createQueueEntry(terminal, { foreground: false })
    queuedByTerminal.set(terminal, entry)
    enqueueChunk(entry, '\x1b[?2026h')
    expect(isPaneHoldingSynchronizedFrame(pane)).toBe(true)
    discardTerminalOutput(terminal)
    expect(isPaneHoldingSynchronizedFrame(pane)).toBe(false)

    // Pending unparsed output in xterm's internal _writeBuffer during async OSC pause.
    const osc = registerAsyncPauseOsc(terminal, 999)
    const done = writeAndWait(terminal, '\x1b]999;wait\x07\x1b[?2026h')
    await osc.paused
    expect(isPaneHoldingSynchronizedFrame(pane)).toBe(true)
    osc.release()
    await done
    expect(terminal.modes.synchronizedOutputMode).toBe(true)
    expect(isPaneHoldingSynchronizedFrame(pane)).toBe(true)
    await writeAndWait(terminal, '\x1b[?2026l')
    expect(isPaneHoldingSynchronizedFrame(pane)).toBe(false)
  })

  it('never force-collapses a hidden observer-paused xterm while DEC-2026 is open and collapses immediately once settled', async () => {
    const { terminal, pane } = createRealPane(true)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests simulate an observer-paused hidden xterm render service.
    const { _core: core } = terminal as unknown as XtermCoreProbe
    core._renderService._isPaused = true

    await writeAndWait(terminal, 'previous coherent content')
    await writeAndWait(terminal, '\x1b[?2026h\x1b[2J')
    expect(terminal.modes.synchronizedOutputMode).toBe(true)

    vi.useFakeTimers()
    const canvas = document.createElement('canvas')
    canvas.width = 800
    canvas.height = 600
    document.body.appendChild(canvas)
    disposables.push(() => {
      stopReleasingWebglCanvasBacking(canvas)
      canvas.remove()
    })

    releaseWebglCanvasBackingWhileHidden(
      canvas,
      () => true,
      vi.fn(),
      { isSynchronizedFrameActive: () => isPaneHoldingSynchronizedFrame(pane) },
      terminal
    )
    setWebglPaneSuspended(terminal, true)

    // Even well past 30s + 2s, an observer-paused DEC-2026 frame must keep its real WebGL canvas intact.
    await vi.advanceTimersByTimeAsync(HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS + 10_000)
    expect(canvas.width).toBe(800)
    expect(canvas.height).toBe(600)

    // Closing DEC-2026 triggers onWriteParsed and collapses the hidden canvas immediately.
    const closeDone = writeAndWait(terminal, 'final frame\x1b[?2026l')
    await vi.advanceTimersByTimeAsync(20)
    await closeDone
    expect(canvas.width).toBe(0)
    expect(canvas.height).toBe(0)
  })

  it('collapses after a restarted xterm watchdog when tab suspension overlaps chat cover', async () => {
    const { terminal, pane } = createRealPane(true)
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1)
    vi.useFakeTimers()
    const canvas = document.createElement('canvas')
    disposables.push(() => stopReleasingWebglCanvasBacking(canvas))
    releaseWebglCanvasBackingWhileHidden(
      canvas,
      () => true,
      () => {},
      { isSynchronizedFrameActive: () => isPaneHoldingSynchronizedFrame(pane) },
      terminal
    )
    setWebglChatCoverOccluded(terminal, true)
    await vi.advanceTimersByTimeAsync(4_800)
    terminal.write('\x1b[?2026hfirst')
    await vi.advanceTimersByTimeAsync(250)
    expect(canvas.width).toBeGreaterThan(0)
    setWebglPaneSuspended(terminal, true)
    await vi.advanceTimersByTimeAsync(500)
    terminal.write('\x1b[?2026l\x1b[?2026hsecond')
    await vi.advanceTimersByTimeAsync(600)
    expect(terminal.modes.synchronizedOutputMode).toBe(true)
    expect(canvas.width).toBeGreaterThan(0)
    await vi.advanceTimersByTimeAsync(600)
    expect(terminal.modes.synchronizedOutputMode).toBe(false)
    expect(canvas.width).toBe(0)
  })

  it('reclaims a chat-covered frame when a brief unpause starts the watchdog without another parse', async () => {
    const { terminal, pane } = createRealPane(true)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulate xterm intersection changes around a real DEC hold.
    const { _core: core } = terminal as unknown as XtermCoreProbe
    core._renderService._isPaused = true
    await writeAndWait(terminal, '\x1b[?2026h')
    vi.useFakeTimers()
    const canvas = document.createElement('canvas')
    disposables.push(() => stopReleasingWebglCanvasBacking(canvas))
    releaseWebglCanvasBackingWhileHidden(
      canvas,
      () => true,
      () => {},
      { isSynchronizedFrameActive: () => isPaneHoldingSynchronizedFrame(pane) },
      terminal
    )
    setWebglChatCoverOccluded(terminal, true)
    setWebglPaneSuspended(terminal, true)
    await vi.advanceTimersByTimeAsync(7_000)
    expect(terminal.modes.synchronizedOutputMode).toBe(true)
    expect(canvas.width).toBeGreaterThan(0)
    setWebglPaneSuspended(terminal, false)
    core._renderService._isPaused = false
    terminal.refresh(0, terminal.rows - 1)
    core._renderService._isPaused = true
    setWebglPaneSuspended(terminal, true)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(terminal.modes.synchronizedOutputMode).toBe(false)
    expect(canvas.width).toBe(0)
  })

  it('presents a surviving wake frame on DEC close or watchdog with animation frames withheld', async () => {
    const { terminal, pane } = createRealPane(true)
    vi.useFakeTimers()
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1)
    const write = async (data: string): Promise<void> => {
      const done = writeAndWait(terminal, data)
      await vi.advanceTimersByTimeAsync(20)
      await done
    }
    const frames: string[] = []
    terminal.onRender(() =>
      frames.push(terminal.buffer.active.getLine(0)?.translateToString(true) ?? '')
    )
    await write('\x1b[?2026hwaking')
    // xterm paints the rows queued by open() before the frame starts.
    expect(frames).toEqual([''])
    frames.length = 0
    presentPaneViewport(pane, true)
    presentPaneViewport(pane, true)
    expect(frames).toEqual([])
    await write(' up\x1b[?2026l')
    expect(frames).toEqual(['waking up'])

    // The loss budget blocks WebGL retries even after xterm has installed its DOM fallback.
    pane.webglDisabledAfterContextLoss = true
    pane.webglAddon = null
    await write('\x1b[?2026h\x1b[2J\x1b[Hwatchdog')
    presentPaneViewport(pane, true)
    await vi.advanceTimersByTimeAsync(1_100)
    expect(frames.at(-1)).toBe('watchdog')
    expect(pane.webglDisabledAfterContextLoss).toBe(true)
  })

  it('keeps the full refresh owed if a restored pane hides before DEC close', async () => {
    const { terminal, pane } = createRealPane(true)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulate xterm's observer pause on a real terminal.
    const { _core: core } = terminal as unknown as XtermCoreProbe
    const service = core._renderService
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 0
    service._renderer.value._canvas = canvas
    await writeAndWait(terminal, '\x1b[?2026hopening')
    restoreReleasedPaneWebglCanvas(pane, { width: 800, height: 600 })
    pane.container.style.display = 'none'
    service._isPaused = true
    await writeAndWait(terminal, ' complete\x1b[?2026l')
    expect(service._isPaused).toBe(true)
    expect(service._needsFullRefresh).toBe(true)
    pane.container.style.display = ''
    presentPaneViewport(pane)
    expect(service._isPaused).toBe(false)
    expect(service._needsFullRefresh).toBe(false)
  })

  it('never paints an erased Frame B when Frame A closes into Frame B before timeout, and presents synchronously on close or watchdog with rAF withheld', async () => {
    const { terminal, pane } = createRealPane(true)
    await writeAndWait(terminal, 'initial content')

    // Withhold requestAnimationFrame completely to verify synchronous completion independent of rAF.
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1)

    const renderRowsCalls: { syncActive: boolean; firstLine: string }[] = []
    const canvas = document.createElement('canvas')
    canvas.width = 0
    canvas.height = 0
    document.body.appendChild(canvas)
    disposables.push(() => canvas.remove())

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests wrap the real xterm renderer to observe renderRows calls during DEC-2026 restore.
    const { _core: core } = terminal as unknown as XtermCoreProbe
    const origRenderer = core._renderService._renderer.value
    const origRenderRows = origRenderer.renderRows.bind(origRenderer)
    origRenderer._canvas = canvas
    origRenderer._devicePixelRatio = window.devicePixelRatio
    origRenderer.renderRows = (start: number, end: number) => {
      renderRowsCalls.push({
        syncActive: terminal.modes.synchronizedOutputMode,
        firstLine: terminal.buffer.active.getLine(0)?.translateToString(true) ?? ''
      })
      origRenderRows(start, end)
    }

    vi.useFakeTimers()

    // Open Frame A and erase screen after collapse.
    const openA = writeAndWait(terminal, '\x1b[?2026h\x1b[2J\x1b[H')
    await vi.advanceTimersByTimeAsync(20)
    await openA
    expect(terminal.modes.synchronizedOutputMode).toBe(true)
    renderRowsCalls.length = 0

    // happy-dom has no cell metrics, so xterm resets these dimensions on every resize.
    const setCellGridSize = (): void => {
      Object.assign(origRenderer.dimensions?.device?.canvas ?? {}, { width: 800, height: 600 })
    }
    setCellGridSize()
    restoreReleasedPaneWebglCanvas(pane, { width: 800, height: 600 })
    expect(canvas.width).toBe(800)
    expect(canvas.height).toBe(600)
    expect(renderRowsCalls).toEqual([])

    const repairDpr = (mode: 'resize' | 'wake'): void => {
      setCellGridSize()
      origRenderer._devicePixelRatio = window.devicePixelRatio + 1
      expect(repairPaneWebglCanvasDpr(pane, mode)).toBe('repaired')
      origRenderer._devicePixelRatio = window.devicePixelRatio
    }
    repairDpr('resize')
    expect(renderRowsCalls).toEqual([])

    // 450ms later, close Frame A and immediately open+erase Frame B in one write.
    await vi.advanceTimersByTimeAsync(450)
    const transitionAB = writeAndWait(terminal, 'frame A\x1b[?2026l\x1b[?2026h\x1b[2J\x1b[H')
    await vi.advanceTimersByTimeAsync(20)
    await transitionAB
    expect(terminal.modes.synchronizedOutputMode).toBe(true)

    expect(renderRowsCalls).toEqual([{ syncActive: false, firstLine: 'frame A' }])
    await vi.advanceTimersByTimeAsync(700)
    expect(renderRowsCalls).toHaveLength(1)

    // Wake can repair DPR mid-frame before the first atlas sweep registers a close callback.
    repairDpr('wake')
    expect(renderRowsCalls).toHaveLength(1)
    const closeB = writeAndWait(terminal, 'coherent frame B\x1b[?2026l')
    await vi.advanceTimersByTimeAsync(20)
    await closeB
    expect(renderRowsCalls.at(-1)).toEqual({ syncActive: false, firstLine: 'coherent frame B' })

    // Watchdog fallback: if a post-collapse frame never closes while rAF is withheld, xterm's 1000ms
    // watchdog clears synchronizedOutput and the non-forcing check presents synchronously.
    const openC = writeAndWait(terminal, '\x1b[?2026h\x1b[2J\x1b[Hwatchdog frame C')
    await vi.advanceTimersByTimeAsync(20)
    await openC
    renderRowsCalls.length = 0
    canvas.width = 0
    canvas.height = 0
    restoreReleasedPaneWebglCanvas(pane, { width: 800, height: 600 })
    expect(renderRowsCalls).toEqual([])
    await vi.advanceTimersByTimeAsync(1_100)
    expect(terminal.modes.synchronizedOutputMode).toBe(false)
    expect(renderRowsCalls.length).toBeGreaterThan(0)
    expect(renderRowsCalls.every((call) => call.syncActive === false)).toBe(true)
    expect(renderRowsCalls.at(-1)?.firstLine).toBe('watchdog frame C')
  })
})
