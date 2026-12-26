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

      // With 6 synchronized owners A-F oldest-first, reclassifying A as full-hidden must evict A and B (retaining C,D,E,F).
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
})
