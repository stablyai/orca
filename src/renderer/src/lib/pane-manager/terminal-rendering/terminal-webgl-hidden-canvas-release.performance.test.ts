import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagedPaneInternal } from '../pane-manager-types'

// Guards terminal WebGL GPU memory release & hidden-tab retention invariants (PR #69938 / #70364).
const parkVisibility = {
  visible: true,
  listeners: new Set<() => void>()
}

vi.mock('../../window-activity/window-park-visibility', () => ({
  getWindowParkVisible: () => parkVisibility.visible,
  subscribeWindowParkVisibility: (onChange: () => void) => {
    parkVisibility.listeners.add(onChange)
    return () => parkVisibility.listeners.delete(onChange)
  }
}))

vi.mock('./pane-webgl-renderer', () => ({
  attachWebgl: vi.fn(),
  clearTerminalWebglAttachBackoff: vi.fn(),
  clearWebglTextureAtlas: vi.fn(),
  disposeWebgl: vi.fn((pane: ManagedPaneInternal) => {
    pane.webglAddon = null
  }),
  isPaneAwaitingWebglAddon: () => false,
  isPaneWebglContextLost: vi.fn(() => false),
  markComplexScriptOutput: vi.fn(),
  resetWebglTextureAtlas: vi.fn(),
  shouldUseTerminalWebgl: vi.fn(() => true)
}))

vi.mock('../pane-focus/pane-cursor-blink-suspension', () => ({
  resumeTerminalCursorBlink: vi.fn(),
  suspendTerminalCursorBlink: vi.fn()
}))

vi.mock('./pane-webgl-reattach', () => ({
  clearPaneWebglContextLossForRetry: vi.fn(() => true),
  rebuildAttachedWebgl: vi.fn(),
  reattachWebglIfNeeded: vi.fn()
}))

vi.mock('./terminal-hidden-dom-renderer', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    isHiddenDomRendererDetached: vi.fn(() => false),
    restoreDomRendererIfMissing: vi.fn()
  }
})

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = []
  callback: ResizeObserverCallback
  observed = new Set<Element>()
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    FakeResizeObserver.instances.push(this)
  }
  observe(target: Element): void {
    this.observed.add(target)
  }
  disconnect(): void {
    this.observed.clear()
  }
  trigger(target: Element, width: number, height: number): void {
    if (!this.observed.has(target)) {
      return
    }
    const entry = {
      target,
      contentRect: { width, height },
      devicePixelContentBoxSize: [{ inlineSize: width, blockSize: height }]
    }
    this.callback(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the observer callback only reads target, contentRect, and devicePixelContentBoxSize.
      [entry as unknown as ResizeObserverEntry],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the observer callback ignores the second ResizeObserver parameter.
      this as unknown as ResizeObserver
    )
  }
}

class FakeMutationObserver {
  static instances: FakeMutationObserver[] = []
  callback: MutationCallback
  constructor(callback: MutationCallback) {
    this.callback = callback
    FakeMutationObserver.instances.push(this)
  }
  observe(): void {}
  disconnect(): void {}
  trigger(): void {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mutation callback ignores both arguments and re-reads canvas dimensions directly.
    this.callback([], this as unknown as MutationObserver)
  }
}

function createFakeCanvas(
  width = 800,
  height = 600,
  options?: { rafQueue?: Map<number, () => void> }
): HTMLCanvasElement {
  let nextRafId = 1
  const rafQueue = options?.rafQueue
  const view = {
    ResizeObserver: FakeResizeObserver,
    MutationObserver: FakeMutationObserver,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    ...(rafQueue
      ? {
          requestAnimationFrame: (cb: () => void) => {
            const id = nextRafId++
            rafQueue.set(id, cb)
            return id
          },
          cancelAnimationFrame: (id: number) => {
            rafQueue.delete(id)
          }
        }
      : {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the release helper only reads width, height, and ownerDocument.defaultView on the canvas.
  return {
    width,
    height,
    ownerDocument: { defaultView: view }
  } as unknown as HTMLCanvasElement
}

let nextPaneId = 1
function createFakePane(options?: {
  syncOutput?: boolean
  hasWebgl?: boolean
  id?: number
  clearLigatures?: () => void
}): ManagedPaneInternal {
  const id = options?.id ?? nextPaneId++
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the pane lifecycle fields accessed by suspension, retention, and light-resume checks are supplied.
  return {
    id,
    terminal: {
      blur: vi.fn(),
      rows: 24,
      refresh: vi.fn(),
      modes: { synchronizedOutputMode: options?.syncOutput === true }
    },
    webglAddon: options?.hasWebgl === false ? null : {},
    ligaturesAddon: options?.clearLigatures ? { clearCache: options.clearLigatures } : null,
    webglAttachmentDeferred: false,
    webglRebuildDeferred: false,
    webglDisabledAfterContextLoss: false,
    webglAttachFailedSinceRecovery: false,
    gpuRenderingEnabled: true
  } as unknown as ManagedPaneInternal
}

describe('terminal WebGL hidden GPU release and retention invariants', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    parkVisibility.visible = true
    parkVisibility.listeners.clear()
    FakeResizeObserver.instances = []
    FakeMutationObserver.instances = []
    nextPaneId = 1
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('releases active backing after 30s of window hide, tracks overlapping deadlines, and recollapses hidden regrowth immediately', async () => {
    const mod = await import('./terminal-webgl-hidden-canvas-release')
    const systemResumedListeners = new Set<() => void>()
    let nativeShown = true
    vi.stubGlobal('window', {
      api: {
        ui: {
          isWindowShown: () => Promise.resolve(nativeShown),
          onSystemResumed: (cb: () => void) => {
            systemResumedListeners.add(cb)
            return () => {
              systemResumedListeners.delete(cb)
            }
          }
        }
      }
    })
    const canvas = createFakeCanvas(1280, 720)
    const terminal = { modes: { synchronizedOutputMode: false } }
    const onRelease = vi.fn()
    const restore = vi.fn((size: { width: number; height: number } | null) => {
      canvas.width = size?.width ?? 1280
      canvas.height = size?.height ?? 720
    })

    mod.releaseWebglCanvasBackingWhileHidden(canvas, () => true, restore, onRelease, terminal)
    FakeResizeObserver.instances.at(-1)!.trigger(canvas, 1280, 720)
    expect(parkVisibility.listeners.size).toBe(1)

    // Overlapping deadlines: 29s window-hidden + chat occlusion must still fire at 30s (not 34s).
    parkVisibility.visible = false
    parkVisibility.listeners.forEach((listener) => listener())
    await vi.advanceTimersByTimeAsync(29_000)
    mod.setWebglChatCoverOccluded(terminal, true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(canvas.width).toBe(0)
    expect(onRelease).toHaveBeenCalledTimes(1)

    // Hidden DPR/zoom regrowth after release recollapses immediately without waiting another 30s or re-running atlas shrink/flush.
    canvas.width = 1600
    canvas.height = 900
    FakeMutationObserver.instances.at(-1)!.trigger()
    expect(canvas.width).toBe(0)
    expect(canvas.height).toBe(0)
    expect(onRelease).toHaveBeenCalledTimes(1)

    // Restore synchronously at the last measured box, not the hidden regrowth's cell-grid size, once both hidden reasons clear.
    mod.setWebglChatCoverOccluded(terminal, false)
    expect(restore).not.toHaveBeenCalled()
    parkVisibility.visible = true
    parkVisibility.listeners.forEach((listener) => listener())
    expect(restore).toHaveBeenCalledWith({ width: 1280, height: 720 })
    expect(mod.isWebglCanvasBackingReleased(canvas)).toBe(false)

    // Reverse overlap: 4.5s chat-cover + window hide + chat close must wait full 30s of window hide.
    mod.setWebglChatCoverOccluded(terminal, true)
    await vi.advanceTimersByTimeAsync(4_500)
    parkVisibility.visible = false
    parkVisibility.listeners.forEach((listener) => listener())
    mod.setWebglChatCoverOccluded(terminal, false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(canvas.width).toBe(1280)
    await vi.advanceTimersByTimeAsync(29_000)
    expect(canvas.width).toBe(0)

    // System resume keeps genuinely minimized windows collapsed (isWindowShown=false), but restores visible macOS displays stuck in stale hidden state (isWindowShown=true).
    restore.mockClear()
    nativeShown = false
    systemResumedListeners.forEach((cb) => cb())
    await vi.advanceTimersByTimeAsync(0)
    expect(restore).not.toHaveBeenCalled()
    expect(canvas.width).toBe(0)

    nativeShown = true
    systemResumedListeners.forEach((cb) => cb())
    await vi.advanceTimersByTimeAsync(0)
    expect(restore).toHaveBeenCalledWith({ width: 1280, height: 720 })
    expect(canvas.width).toBe(1280)

    // Active DEC-2026 frame defers collapse without forcing a 0x0 release while open, and collapses once settled.
    terminal.modes.synchronizedOutputMode = true
    mod.setWebglChatCoverOccluded(terminal, true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(canvas.width).toBe(1280)
    mod.setWebglPaneSuspended(terminal, true)
    mod.setWebglChatCoverOccluded(terminal, false)
    terminal.modes.synchronizedOutputMode = false
    await vi.advanceTimersByTimeAsync(29_500)
    terminal.modes.synchronizedOutputMode = true
    await vi.advanceTimersByTimeAsync(500)
    expect(canvas.width).toBe(1280)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(canvas.width).toBe(1280)
    terminal.modes.synchronizedOutputMode = false
    await vi.advanceTimersByTimeAsync(250)
    expect(canvas.width).toBe(0)
    mod.stopReleasingWebglCanvasBacking(canvas)
    expect(parkVisibility.listeners.size).toBe(0)
  })

  it('preserves wake eligibility across 0-canvas rebuilds while wake query is pending, honors native hides immediately, and expires on genuine visibilitychange', async () => {
    const mod = await import('./terminal-webgl-hidden-canvas-release')
    const systemResumedListeners = new Set<() => void>()
    const shownListeners = new Set<(shown: boolean) => void>()
    const visibilityListeners = new Set<() => void>()
    const queryResolvers: ((shown: boolean) => void)[] = []
    parkVisibility.visible = false

    const fakeDocument = {
      visibilityState: 'hidden',
      addEventListener: (event: string, cb: () => void) => {
        if (event === 'visibilitychange') {
          visibilityListeners.add(cb)
        }
      },
      removeEventListener: (event: string, cb: () => void) => {
        if (event === 'visibilitychange') {
          visibilityListeners.delete(cb)
        }
      }
    }
    vi.stubGlobal('document', fakeDocument)
    vi.stubGlobal('window', {
      api: {
        ui: {
          isWindowShown: () =>
            new Promise<boolean>((resolve) => {
              queryResolvers.push(resolve)
            }),
          onWindowShownChanged: (cb: (shown: boolean) => void) => {
            shownListeners.add(cb)
            return () => shownListeners.delete(cb)
          },
          onSystemResumed: (cb: () => void) => {
            systemResumedListeners.add(cb)
            return () => systemResumedListeners.delete(cb)
          }
        }
      }
    })

    // Rebuild last canvas BEFORE wake query resolves: replacement canvas requeries and stays visible past 30s.
    const firstCanvas = createFakeCanvas(800, 600)
    mod.releaseWebglCanvasBackingWhileHidden(firstCanvas, () => true, vi.fn(), undefined, {})
    FakeResizeObserver.instances.at(-1)!.trigger(firstCanvas, 800, 600)
    systemResumedListeners.forEach((cb) => cb())
    mod.stopReleasingWebglCanvasBacking(firstCanvas)

    const rebuiltCanvas = createFakeCanvas(800, 600)
    const rebuiltRestore = vi.fn(() => {
      rebuiltCanvas.width = 800
      rebuiltCanvas.height = 600
    })
    mod.releaseWebglCanvasBackingWhileHidden(
      rebuiltCanvas,
      () => true,
      rebuiltRestore,
      undefined,
      {}
    )
    FakeResizeObserver.instances.at(-1)!.trigger(rebuiltCanvas, 800, 600)
    // Resolve both the discarded wake query and the replacement query as shown=true.
    queryResolvers.splice(0).forEach((resolve) => resolve(true))
    await vi.advanceTimersByTimeAsync(35_000)
    expect(rebuiltCanvas.width).toBe(800)

    // Native hide is honored immediately (collapses after 30s), while preserving wake eligibility if unminimized while still stale-hidden.
    shownListeners.forEach((cb) => cb(false))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(rebuiltCanvas.width).toBe(0)
    shownListeners.forEach((cb) => cb(true))
    expect(rebuiltRestore).toHaveBeenCalledTimes(1)
    expect(rebuiltCanvas.width).toBe(800)

    // Genuine document visibilitychange expires wake eligibility so an occluded hidden window collapses again after 30s.
    Array.from(visibilityListeners).forEach((cb) => cb())
    await vi.advanceTimersByTimeAsync(30_000)
    expect(rebuiltCanvas.width).toBe(0)
    mod.stopReleasingWebglCanvasBacking(rebuiltCanvas)
  })

  it('restores visible panes first on unminimize, staggers invisible prewarmed restores after paint, and promotes selected panes immediately', async () => {
    const mod = await import('./terminal-webgl-hidden-canvas-release')
    const rafQueue = new Map<number, () => void>()
    const restoreOrder: string[] = []
    let prewarm1Releasable = false
    let prewarm2Releasable = false
    let prewarm3Releasable = false

    const prewarm1 = createFakeCanvas(800, 600, { rafQueue })
    const prewarm2 = createFakeCanvas(800, 600, { rafQueue })
    const prewarm3 = createFakeCanvas(800, 600, { rafQueue })
    const visible = createFakeCanvas(1280, 720, { rafQueue })

    const makeRestore = (label: string, canvas: HTMLCanvasElement, w: number, h: number) =>
      vi.fn(() => {
        restoreOrder.push(label)
        canvas.width = w
        canvas.height = h
      })

    const rPrewarm1 = makeRestore('prewarm1', prewarm1, 800, 600)
    const rPrewarm2 = makeRestore('prewarm2', prewarm2, 800, 600)
    const rPrewarm3 = makeRestore('prewarm3', prewarm3, 800, 600)
    const rVisible = makeRestore('visible', visible, 1280, 720)

    // Register invisible prewarmed panes BEFORE the visible pane to verify visible-first priority.
    mod.releaseWebglCanvasBackingWhileHidden(
      prewarm1,
      () => prewarm1Releasable,
      rPrewarm1,
      undefined,
      {},
      () => () => {}
    )
    mod.releaseWebglCanvasBackingWhileHidden(
      prewarm2,
      () => prewarm2Releasable,
      rPrewarm2,
      undefined,
      {},
      () => () => {}
    )
    mod.releaseWebglCanvasBackingWhileHidden(
      prewarm3,
      () => prewarm3Releasable,
      rPrewarm3,
      undefined,
      {},
      () => () => {}
    )
    mod.releaseWebglCanvasBackingWhileHidden(visible, () => true, rVisible, undefined, {})
    FakeResizeObserver.instances.at(-1)!.trigger(visible, 1280, 720)

    // Minimize past 30s: all four canvases collapse.
    parkVisibility.visible = false
    parkVisibility.listeners.forEach((listener) => listener())
    await vi.advanceTimersByTimeAsync(30_000)
    expect([prewarm1.width, prewarm2.width, prewarm3.width, visible.width]).toEqual([0, 0, 0, 0])

    // Unminimize: ONLY the visible pane restores synchronously before paint.
    parkVisibility.visible = true
    parkVisibility.listeners.forEach((listener) => listener())
    expect(restoreOrder).toEqual(['visible'])
    expect(visible.width).toBe(1280)
    expect([prewarm1.width, prewarm2.width, prewarm3.width]).toEqual([0, 0, 0])

    // Selecting prewarm3 before staggered upload runs promotes and restores it immediately.
    FakeResizeObserver.instances[2].trigger(prewarm3, 800, 600)
    expect(restoreOrder).toEqual(['visible', 'prewarm3'])
    expect(prewarm3.width).toBe(800)

    // Prewarm2 hover ends before its turn: must be skipped without uploading.
    prewarm2Releasable = true

    // Flush the first RAF + post-paint micro-turn: only prewarm1 restores, and prewarm2 is skipped.
    const firstRafs = Array.from(rafQueue.entries())
    rafQueue.clear()
    firstRafs.forEach(([, cb]) => cb())
    await vi.advanceTimersByTimeAsync(0)
    expect(restoreOrder).toEqual(['visible', 'prewarm3', 'prewarm1'])
    expect(prewarm1.width).toBe(800)
    expect(prewarm2.width).toBe(0)

    // Flush remaining frames: prewarm2 stays collapsed because it became releasable.
    const nextRafs = Array.from(rafQueue.entries())
    rafQueue.clear()
    nextRafs.forEach(([, cb]) => cb())
    await vi.advanceTimersByTimeAsync(20)
    expect(restoreOrder).toEqual(['visible', 'prewarm3', 'prewarm1'])

    prewarm1Releasable = true
    for (const c of [prewarm1, prewarm2, prewarm3, visible]) {
      mod.stopReleasingWebglCanvasBacking(c)
    }

    // Finding #12: Measured hidden prewarm (real layout box, isVisible=false) registered before the visible pane
    // defers after visible paint on unminimize, and promotes immediately on selection without waiting for resize.
    const measuredOrder: string[] = []
    let measuredVisible = false
    const measuredPrewarmTerm = { modes: { synchronizedOutputMode: false } }
    const measuredPrewarm = createFakeCanvas(800, 600, { rafQueue })
    const activePaneCanvas = createFakeCanvas(1280, 720, { rafQueue })
    mod.releaseWebglCanvasBackingWhileHidden(
      measuredPrewarm,
      () => false,
      () => {
        measuredOrder.push('measured-prewarm')
        measuredPrewarm.width = 800
        measuredPrewarm.height = 600
      },
      { isVisible: () => measuredVisible },
      measuredPrewarmTerm,
      () => () => {}
    )
    FakeResizeObserver.instances.at(-1)!.trigger(measuredPrewarm, 800, 600)
    mod.releaseWebglCanvasBackingWhileHidden(
      activePaneCanvas,
      () => true,
      () => {
        measuredOrder.push('active-visible')
        activePaneCanvas.width = 1280
        activePaneCanvas.height = 720
      },
      { isVisible: () => true },
      {}
    )
    FakeResizeObserver.instances.at(-1)!.trigger(activePaneCanvas, 1280, 720)

    parkVisibility.visible = false
    parkVisibility.listeners.forEach((listener) => listener())
    await vi.advanceTimersByTimeAsync(30_000)
    expect([measuredPrewarm.width, activePaneCanvas.width]).toEqual([0, 0])

    parkVisibility.visible = true
    parkVisibility.listeners.forEach((listener) => listener())
    expect(measuredOrder).toEqual(['active-visible'])
    expect(measuredPrewarm.width).toBe(0)

    // Selection flips isVisible=true and calls setWebglPaneSuspended(false) without any ResizeObserver resize.
    measuredVisible = true
    mod.setWebglPaneSuspended(measuredPrewarmTerm, false)
    expect(measuredOrder).toEqual(['active-visible', 'measured-prewarm'])
    expect(measuredPrewarm.width).toBe(800)
    mod.stopReleasingWebglCanvasBacking(measuredPrewarm)
    mod.stopReleasingWebglCanvasBacking(activePaneCanvas)
  })

  // #70472: the hover veto ends before ResizeObserver reports the promoted pane's box.
  it('keeps the backing on promotion after the hidden deadline', async () => {
    const mod = await import('./terminal-webgl-hidden-canvas-release')
    const canvas = createFakeCanvas()
    const key = {}
    let active = false
    mod.releaseWebglCanvasBackingWhileHidden(canvas, () => active, vi.fn(), undefined, key)
    mod.setWebglPaneSuspended(key, true)
    await vi.advanceTimersByTimeAsync(31_000)
    active = true
    Object.assign(canvas, { isConnected: true, getClientRects: () => [{}] })
    mod.setWebglPaneSuspended(key, false)
    expect(canvas.width).toBe(800)
    mod.stopReleasingWebglCanvasBacking(canvas)
  })

  it('shrinks only uploaded atlas textures (even when version is -1) and suppresses inline-image repaints while released', async () => {
    const releaseMod = await import('./terminal-webgl-hidden-canvas-release')
    const repaintMod = await import('./terminal-image-added-repaint')
    const texImage2D = vi.fn()
    const flush = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: shrinkHiddenWebglAtlasTextures only passes entry.texture as an opaque handle to mocked bindTexture.
    const uploadedEntry = { texture: {} as WebGLTexture, version: -1 }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused pre-allocated handles remain 1x1 and must be skipped.
    const unusedEntry = { texture: {} as WebGLTexture, version: -1 }
    const glyphRenderer = {
      _atlasTextures: [uploadedEntry, unusedEntry],
      _uploadedTextureCount: 1
    }
    const addon = {
      _renderer: {
        renderRows: () => {
          glyphRenderer._uploadedTextureCount = 1
        },
        _gl: {
          TEXTURE0: 0,
          TEXTURE_2D: 1,
          RGBA: 2,
          UNSIGNED_BYTE: 3,
          activeTexture: vi.fn(),
          bindTexture: vi.fn(),
          texImage2D,
          flush
        },
        _glyphRenderer: { value: glyphRenderer }
      }
    }

    const held = createFakeCanvas()
    const heldTerminal = { modes: { synchronizedOutputMode: false } }
    const hooks = releaseMod.createHiddenWebglReleaseHooks(addon)
    releaseMod.releaseWebglCanvasBackingWhileHidden(
      held,
      () => true,
      () => {},
      { ...hooks, isSynchronizedFrameActive: () => true },
      heldTerminal
    )
    FakeResizeObserver.instances.at(-1)!.trigger(held, 800, 600)
    releaseMod.setWebglChatCoverOccluded(heldTerminal, true)
    await vi.advanceTimersByTimeAsync(141_000)
    expect([held.width, held.height]).toEqual([800, 600])
    addon._renderer.renderRows()
    expect(glyphRenderer._uploadedTextureCount).toBe(0)
    expect(texImage2D).toHaveBeenCalledTimes(1)
    expect(flush).toHaveBeenCalledTimes(1)
    releaseMod.setWebglChatCoverOccluded(heldTerminal, false)
    addon._renderer.renderRows()
    expect(glyphRenderer._uploadedTextureCount).toBe(1)
    releaseMod.setWebglChatCoverOccluded(heldTerminal, true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(glyphRenderer._uploadedTextureCount).toBe(0)
    releaseMod.stopReleasingWebglCanvasBacking(held)
    addon._renderer.renderRows()
    expect(glyphRenderer._uploadedTextureCount).toBe(1)

    const canvas = createFakeCanvas(800, 600)
    const refresh = vi.fn()
    const terminal = { rows: 24, refresh }
    let onImage: (() => void) | null = null
    const sub = repaintMod.repaintTerminalAfterImageAdded(terminal, {
      onImageAdded: (listener) => {
        onImage = listener
        return { dispose: vi.fn() }
      }
    })
    releaseMod.releaseWebglCanvasBackingWhileHidden(
      canvas,
      () => true,
      vi.fn(),
      undefined,
      terminal
    )
    FakeResizeObserver.instances.at(-1)!.trigger(canvas, 800, 600)
    releaseMod.setWebglPaneSuspended(terminal, true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(releaseMod.isTerminalWebglBackingReleased(terminal)).toBe(true)

    onImage!()
    await Promise.resolve()
    expect(refresh).not.toHaveBeenCalled()

    sub?.dispose()
    releaseMod.stopReleasingWebglCanvasBacking(canvas)
  })

  // #70364: Windows and Linux retain six contexts across tabs and shrink to four on full worktree hide.
  it.each(['Windows', 'Linux'])(
    'retains six tab contexts on %s and preserves true LRU order across six-to-four synchronized transitions',
    async (userAgent) => {
      vi.stubGlobal('navigator', { userAgent })
      const control = await import('./pane-rendering-control')
      const split = Array.from({ length: 6 }, () => createFakePane())
      control.suspendPaneManagerRendering(split, () => split, true, {
        mode: 'tab',
        preferredPaneId: split[0].id
      })
      control.suspendPaneManagerRendering(split, () => split, true, {
        mode: 'full',
        preserveOrderIfRetained: true
      })
      expect(split.filter((pane) => pane.webglAddon)).toHaveLength(4)
      expect(split[0].webglAddon).not.toBeNull()
      control.resumeLightTabPaneRendering(split, split)

      const older = Array.from({ length: 3 }, () => createFakePane())
      const newer = Array.from({ length: 3 }, () => createFakePane())
      control.suspendPaneManagerRendering(older, () => older, true, 'tab')
      control.suspendPaneManagerRendering(newer, () => newer, true, 'tab')
      expect(control.canLightResumePaneRendering((visit) => older.some(visit))).toBe(true)
      control.suspendPaneManagerRendering(older, () => older, true, {
        preserveOrderIfRetained: true
      })
      expect(older.every((pane) => !pane.webglAddon)).toBe(true)
      expect(control.canLightResumePaneRendering((visit) => newer.some(visit))).toBe(true)
      control.resumeLightTabPaneRendering(newer, newer)

      // P2 #7: With 6 synchronized owners A-F oldest-first, reclassifying A as full-hidden must evict A and B (retaining C,D,E,F).
      const syncOwners = Array.from({ length: 6 }, () => ({
        owner: {},
        pane: createFakePane({ syncOutput: true })
      }))
      for (const entry of syncOwners) {
        expect(
          control.suspendPaneManagerRendering(entry.owner, () => [entry.pane], true, 'tab')
        ).toBe(false)
      }
      control.suspendPaneManagerRendering(syncOwners[0].owner, () => [syncOwners[0].pane], true, {
        mode: 'full',
        preserveOrderIfRetained: true
      })
      expect(syncOwners[0].pane.webglAddon).toBeNull()
      expect(syncOwners[1].pane.webglAddon).toBeNull()
      expect(syncOwners.slice(2).every((entry) => entry.pane.webglAddon !== null)).toBe(true)
      for (const entry of syncOwners.slice(2)) {
        control.resumeLightTabPaneRendering([entry.pane], entry.owner)
      }
    }
  )

  it('retains individual panes up to budget for oversized splits favoring focused pane and keeps speculative prewarm expiry from evicting active tabs', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Electron' })
    const control = await import('./pane-rendering-control')

    // UX #8: Oversized 7-pane Linux tab hide keeps 6 contexts (including focused pane #4) and warm ligatures; disposes only 1 overflow pane.
    const ligatureClears = Array.from({ length: 7 }, () => vi.fn())
    const sevenSplit = {
      owner: {},
      panes: Array.from({ length: 7 }, (_, i) =>
        createFakePane({ id: i + 1, clearLigatures: ligatureClears[i] })
      )
    }
    expect(
      control.suspendPaneManagerRendering(sevenSplit.owner, () => sevenSplit.panes, true, {
        mode: 'tab',
        preferredPaneId: 4
      })
    ).toBe(false)
    expect(sevenSplit.panes.filter((p) => p.webglAddon !== null)).toHaveLength(6)
    expect(sevenSplit.panes[3].webglAddon).not.toBeNull()
    expect(ligatureClears[3]).not.toHaveBeenCalled()
    control.resumeLightTabPaneRendering(sevenSplit.panes, sevenSplit.owner)

    // UX #8: Oversized 5-pane full hide keeps 4 contexts (including focused pane #5) and disposes only 1 overflow pane.
    const fiveFull = {
      owner: {},
      panes: Array.from({ length: 5 }, (_, i) => createFakePane({ id: i + 1 }))
    }
    expect(
      control.suspendPaneManagerRendering(fiveFull.owner, () => fiveFull.panes, true, {
        mode: 'full',
        preferredPaneId: 5
      })
    ).toBe(false)
    expect(fiveFull.panes.filter((p) => p.webglAddon !== null)).toHaveLength(4)
    expect(fiveFull.panes[4].webglAddon).not.toBeNull()
    control.resumeLightTabPaneRendering(fiveFull.panes, fiveFull.owner)

    // UX #9: Ending speculative hover prewarm (retain: false) disposes H without shrinking or evicting active workspace tabs A-F.
    const activeTabs = Array.from({ length: 6 }, () => ({
      owner: {},
      pane: createFakePane()
    }))
    for (const tab of activeTabs) {
      expect(control.suspendPaneManagerRendering(tab.owner, () => [tab.pane], true, 'tab')).toBe(
        false
      )
    }
    const speculativePrewarm = { owner: {}, pane: createFakePane() }
    expect(
      control.suspendPaneManagerRendering(
        speculativePrewarm.owner,
        () => [speculativePrewarm.pane],
        true,
        { mode: 'full', retain: false }
      )
    ).toBe(true)
    expect(speculativePrewarm.pane.webglAddon).toBeNull()
    expect(activeTabs.every((tab) => tab.pane.webglAddon !== null)).toBe(true)
    // Finding #13: Still-leased keyboard neighbor (retain: 'spare-only') does NOT evict when full,
    // stays warm when spare capacity exists, and yields first when a real tab needs the slot.
    const spareNeighborFull = { owner: {}, pane: createFakePane() }
    expect(
      control.suspendPaneManagerRendering(
        spareNeighborFull.owner,
        () => [spareNeighborFull.pane],
        true,
        { mode: 'full', retain: 'spare-only' }
      )
    ).toBe(true)
    expect(spareNeighborFull.pane.webglAddon).toBeNull()
    expect(activeTabs.every((tab) => tab.pane.webglAddon !== null)).toBe(true)

    // Free one slot: held neighbor now retains in the spare slot and yields first to a new real tab.
    control.resumeLightTabPaneRendering([activeTabs[0].pane], activeTabs[0].owner)
    const spareNeighborWarm = { owner: {}, pane: createFakePane() }
    expect(
      control.suspendPaneManagerRendering(
        spareNeighborWarm.owner,
        () => [spareNeighborWarm.pane],
        true,
        { mode: 'full', retain: 'spare-only' }
      )
    ).toBe(false)
    expect(spareNeighborWarm.pane.webglAddon).not.toBeNull()
    const newRealTab = { owner: {}, pane: createFakePane() }
    expect(
      control.suspendPaneManagerRendering(newRealTab.owner, () => [newRealTab.pane], true, 'tab')
    ).toBe(false)
    expect(spareNeighborWarm.pane.webglAddon).toBeNull()
    expect(activeTabs.slice(1).every((tab) => tab.pane.webglAddon !== null)).toBe(true)
    control.resumeLightTabPaneRendering([newRealTab.pane], newRealTab.owner)
    for (const tab of activeTabs.slice(1)) {
      control.resumeLightTabPaneRendering([tab.pane], tab.owner)
    }

    // Finding #14: Synchronized speculative neighbor yields BEFORE blocking or evicting a real active tab.
    const realSyncTabs = Array.from({ length: 5 }, () => ({
      owner: {},
      pane: createFakePane({ syncOutput: true })
    }))
    for (const tab of realSyncTabs) {
      expect(control.suspendPaneManagerRendering(tab.owner, () => [tab.pane], true, 'tab')).toBe(
        false
      )
    }
    const specSyncNeighbor = { owner: {}, pane: createFakePane({ syncOutput: true }) }
    expect(
      control.suspendPaneManagerRendering(
        specSyncNeighbor.owner,
        () => [specSyncNeighbor.pane],
        true,
        { mode: 'full', retain: 'spare-only' }
      )
    ).toBe(false)
    const incomingRealOrdinary = { owner: {}, pane: createFakePane() }
    expect(
      control.suspendPaneManagerRendering(
        incomingRealOrdinary.owner,
        () => [incomingRealOrdinary.pane],
        true,
        'tab'
      )
    ).toBe(false)
    expect(specSyncNeighbor.pane.webglAddon).toBeNull()
    expect(incomingRealOrdinary.pane.webglAddon).not.toBeNull()
    expect(realSyncTabs.every((tab) => tab.pane.webglAddon !== null)).toBe(true)

    // Finding #15: Reduced full-hide cap (6->4) trims existing entries even when incoming admission fails (pruning speculative first).
    control.resumeLightTabPaneRendering([incomingRealOrdinary.pane], incomingRealOrdinary.owner)
    const specForTrim = { owner: {}, pane: createFakePane({ syncOutput: true }) }
    expect(
      control.suspendPaneManagerRendering(specForTrim.owner, () => [specForTrim.pane], true, {
        mode: 'full',
        retain: 'spare-only'
      })
    ).toBe(false)
    const rejectedOnFullHide = { owner: {}, pane: createFakePane() }
    expect(
      control.suspendPaneManagerRendering(
        rejectedOnFullHide.owner,
        () => [rejectedOnFullHide.pane],
        true,
        'full'
      )
    ).toBe(true)
    expect(rejectedOnFullHide.pane.webglAddon).toBeNull()
    expect(specForTrim.pane.webglAddon).toBeNull()
    expect(realSyncTabs.filter((tab) => tab.pane.webglAddon !== null)).toHaveLength(4)
    for (const tab of realSyncTabs) {
      control.resumeLightTabPaneRendering([tab.pane], tab.owner)
    }
  })

  it('enforces platform LRU cap, preserves order on worktree hide, protects DEC-2026 & destination reveal, and keeps floating tabs fast', async () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Electron',
      maxTouchPoints: 5
    })
    const control = await import('./pane-rendering-control')
    const { disposeWebgl } = await import('./pane-webgl-renderer')
    const owners = Array.from({ length: 6 }, (_, i) => ({
      owner: {},
      pane: createFakePane({ syncOutput: i === 0 })
    }))

    // Touch Mac (iPadOS) gets the non-macOS 4-context budget; floating tab mode still retains under cap.
    for (let i = 0; i < 4; i++) {
      expect(
        control.suspendPaneManagerRendering(owners[i].owner, () => [owners[i].pane], false, 'tab')
      ).toBe(false)
      expect(owners[i].pane.webglAttachmentDeferred).toBe(true)
    }

    // Preparing destination (owners[1]) in layout effect before hiding owners[4] prevents evicting owners[1].
    control.preparePanesForVisibleLayout((visit) => Boolean(visit(owners[1].pane)), owners[1].owner)
    expect(
      control.suspendPaneManagerRendering(owners[4].owner, () => [owners[4].pane], true, 'tab')
    ).toBe(false)
    expect(owners[1].pane.webglAddon).not.toBeNull()

    // Worktree leave preserves already-hidden tab LRU order; hiding owners[5] evicts oldest non-DEC-2026 (owners[2]), sparing DEC-2026 owners[0].
    control.suspendPaneManagerRendering(owners[0].owner, () => [owners[0].pane], true, {
      mode: 'full',
      preserveOrderIfRetained: true
    })
    control.suspendPaneManagerRendering(owners[5].owner, () => [owners[5].pane], true, 'tab')
    expect(owners[0].pane.webglAddon).not.toBeNull()
    expect(owners[2].pane.webglAddon).toBeNull()

    // Floating panel minimize (mode='full', retainHiddenWebgl=false) disposes immediately.
    expect(
      control.suspendPaneManagerRendering(owners[1].owner, () => [owners[1].pane], false, 'full')
    ).toBe(true)
    expect(owners[1].pane.webglAddon).toBeNull()
    expect(control.canLightResumePaneRendering((visit) => Boolean(visit(owners[1].pane)))).toBe(
      false
    )

    // Mixed WebGL + DOM split keeps DOM sibling intact and ligature cache warm on retained tab switch.
    const clearLigatures = vi.fn()
    const mixedWebgl = createFakePane({ hasWebgl: true, clearLigatures })
    const mixedDom = createFakePane({ hasWebgl: false })
    const mixedOwner = {}
    vi.mocked(disposeWebgl).mockClear()
    expect(
      control.suspendPaneManagerRendering(mixedOwner, () => [mixedWebgl, mixedDom], true, 'tab')
    ).toBe(false)
    expect(vi.mocked(disposeWebgl).mock.calls.some(([p]) => p === mixedDom)).toBe(false)
    expect(clearLigatures).not.toHaveBeenCalled()
    expect(mixedDom.terminal.blur).not.toHaveBeenCalled()

    for (const entry of owners) {
      control.preparePanesForVisibleLayout((visit) => Boolean(visit(entry.pane)), entry.owner)
    }
    control.preparePanesForVisibleLayout((visit) => Boolean(visit(mixedWebgl)), mixedOwner)

    // Unparsed plain text can veto collapse without outranking a parsed DEC hold.
    let writeBufferReads = 0
    const countedPane = createFakePane({ syncOutput: false })
    Object.defineProperty(countedPane.terminal, '_core', {
      get: () => {
        writeBufferReads += 1
        return { _writeBuffer: { _writeBuffer: ['plain text'], _bufferOffset: 0 } }
      },
      configurable: true
    })
    const syncKeepers = Array.from({ length: 4 }, () => ({
      owner: {},
      pane: createFakePane({ syncOutput: true })
    }))
    for (const k of syncKeepers) {
      control.suspendPaneManagerRendering(k.owner, () => [k.pane], true, 'tab')
    }
    const rejected = control.suspendPaneManagerRendering({}, () => [countedPane], true, 'tab')
    expect(rejected).toBe(true)
    expect(writeBufferReads).toBe(1)
    expect(syncKeepers.every((k) => k.pane.webglAddon !== null)).toBe(true)
    for (const k of syncKeepers) {
      control.preparePanesForVisibleLayout((visit) => Boolean(visit(k.pane)), k.owner)
    }

    countedPane.webglAddon = createFakePane().webglAddon
    const split = [...syncKeepers.map((keeper) => keeper.pane), countedPane]
    control.suspendPaneManagerRendering(split, () => split, true, {
      preferredPaneId: countedPane.id
    })
    expect(countedPane.webglAddon).toBeNull()
    expect(split.filter((pane) => pane.webglAddon)).toHaveLength(4)
    control.resumeLightTabPaneRendering(split, split)
  })
})
