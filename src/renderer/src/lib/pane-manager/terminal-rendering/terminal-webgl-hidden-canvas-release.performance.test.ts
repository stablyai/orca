import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagedPaneInternal } from '../pane-manager-types'

// Guards terminal WebGL GPU memory release & hidden-tab retention invariants (GPU-MEMORY PR 1).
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

function createFakeCanvas(width = 800, height = 600): HTMLCanvasElement {
  const view = {
    ResizeObserver: FakeResizeObserver,
    MutationObserver: FakeMutationObserver,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the release helper only reads width, height, and ownerDocument.defaultView on the canvas.
  return {
    width,
    height,
    ownerDocument: { defaultView: view }
  } as unknown as HTMLCanvasElement
}

function createFakePane(options?: {
  syncOutput?: boolean
  hasWebgl?: boolean
}): ManagedPaneInternal {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the pane lifecycle fields accessed by suspension, retention, and light-resume checks are supplied.
  return {
    terminal: {
      blur: vi.fn(),
      rows: 24,
      refresh: vi.fn(),
      modes: { synchronizedOutputMode: options?.syncOutput === true }
    },
    webglAddon: options?.hasWebgl === false ? null : {},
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

    // Restore synchronously with the updated dimensions once both hidden reasons clear.
    mod.setWebglChatCoverOccluded(terminal, false)
    expect(restore).not.toHaveBeenCalled()
    parkVisibility.visible = true
    parkVisibility.listeners.forEach((listener) => listener())
    expect(restore).toHaveBeenCalledWith({ width: 1600, height: 900 })
    expect(mod.isWebglCanvasBackingReleased(canvas)).toBe(false)

    // Reverse overlap: 4.5s chat-cover + window hide + chat close must wait full 30s of window hide.
    mod.setWebglChatCoverOccluded(terminal, true)
    await vi.advanceTimersByTimeAsync(4_500)
    parkVisibility.visible = false
    parkVisibility.listeners.forEach((listener) => listener())
    mod.setWebglChatCoverOccluded(terminal, false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(canvas.width).toBe(1600)
    await vi.advanceTimersByTimeAsync(29_000)
    expect(canvas.width).toBe(0)

    // System resume keeps genuinely minimized windows collapsed (isWindowShown=false), but restores visible macOS displays stuck in stale hidden state (isWindowShown=true).
    restore.mockClear()
    nativeShown = false
    expect(systemResumedListeners.size).toBe(1)
    systemResumedListeners.forEach((cb) => cb())
    await vi.advanceTimersByTimeAsync(0)
    expect(restore).not.toHaveBeenCalled()
    expect(canvas.width).toBe(0)

    nativeShown = true
    systemResumedListeners.forEach((cb) => cb())
    await vi.advanceTimersByTimeAsync(0)
    expect(restore).toHaveBeenCalledWith({ width: 1600, height: 900 })
    expect(canvas.width).toBe(1600)

    // Active DEC-2026 frame defers collapse and enforces the 2000ms upper bound even if the frame never closes; returning to a future deadline resets the deferral budget.
    terminal.modes.synchronizedOutputMode = true
    mod.setWebglChatCoverOccluded(terminal, true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(canvas.width).toBe(1600)
    // Remove chat cover while a new 30s suspension deadline remains; second frame must still get a fresh deferral window.
    mod.setWebglPaneSuspended(terminal, true)
    mod.setWebglChatCoverOccluded(terminal, false)
    terminal.modes.synchronizedOutputMode = false
    await vi.advanceTimersByTimeAsync(29_500)
    terminal.modes.synchronizedOutputMode = true
    await vi.advanceTimersByTimeAsync(500)
    expect(canvas.width).toBe(1600)
    await vi.advanceTimersByTimeAsync(1_750)
    expect(canvas.width).toBe(1600)
    await vi.advanceTimersByTimeAsync(250)
    expect(canvas.width).toBe(0)
    mod.stopReleasingWebglCanvasBacking(canvas)

    // Expired non-window deadline vetoed by prewarm still arms a later window-hide deadline, and unminimizing restores the 0x0 canvas.
    parkVisibility.visible = true
    parkVisibility.listeners.forEach((listener) => listener())
    let allowWorktreeRelease = false
    const prewarmCanvas = createFakeCanvas(800, 600)
    const prewarmRestore = vi.fn(() => {
      prewarmCanvas.width = 800
      prewarmCanvas.height = 600
    })
    mod.releaseWebglCanvasBackingWhileHidden(
      prewarmCanvas,
      () => allowWorktreeRelease,
      prewarmRestore,
      undefined,
      {},
      () => () => {}
    )
    // Boxless non-releasable canvas expires boxHiddenDeadline at 30s (vetoed by canRelease=false); minimizing at 40s must still collapse at 70s.
    await vi.advanceTimersByTimeAsync(40_000)
    expect(prewarmCanvas.width).toBe(800)
    parkVisibility.visible = false
    parkVisibility.listeners.forEach((listener) => listener())
    await vi.advanceTimersByTimeAsync(30_000)
    expect(prewarmCanvas.width).toBe(0)
    expect(prewarmRestore).not.toHaveBeenCalled()
    prewarmCanvas.width = 800
    prewarmCanvas.height = 600
    FakeMutationObserver.instances.at(-1)!.trigger()
    expect(prewarmCanvas.width).toBe(0)
    expect(prewarmRestore).not.toHaveBeenCalled()
    // Unminimizing while non-releasable must restore the 0x0 canvas even though boxHiddenDeadline remains expired.
    parkVisibility.visible = true
    parkVisibility.listeners.forEach((listener) => listener())
    expect(prewarmRestore).toHaveBeenCalledTimes(1)
    expect(prewarmCanvas.width).toBe(800)
    allowWorktreeRelease = true
    mod.stopReleasingWebglCanvasBacking(prewarmCanvas)

    // Intervening native shown=true satisfies pending wake recovery, and wake state survives a single-pane WebGL rebuild.
    const shownListeners = new Set<(shown: boolean) => void>()
    const wakeResolvers: ((shown: boolean) => void)[] = []
    parkVisibility.visible = false
    vi.stubGlobal('window', {
      api: {
        ui: {
          isWindowShown: () =>
            new Promise<boolean>((resolve) => {
              wakeResolvers.push(resolve)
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
    const wakeCanvas = createFakeCanvas(800, 600)
    const wakeRestore = vi.fn(() => {
      wakeCanvas.width = 800
      wakeCanvas.height = 600
    })
    mod.releaseWebglCanvasBackingWhileHidden(wakeCanvas, () => true, wakeRestore, undefined, {})
    FakeResizeObserver.instances.at(-1)!.trigger(wakeCanvas, 800, 600)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(wakeCanvas.width).toBe(0)
    systemResumedListeners.forEach((cb) => cb())
    shownListeners.forEach((cb) => cb(true))
    expect(wakeRestore).toHaveBeenCalledTimes(1)
    expect(wakeCanvas.width).toBe(800)
    wakeResolvers.forEach((resolve) => resolve(true))
    await vi.advanceTimersByTimeAsync(0)
    // Rebuild last WebGL canvas while stale-hidden: replacement canvas must stay visible past 30s.
    mod.stopReleasingWebglCanvasBacking(wakeCanvas)
    const rebuiltCanvas = createFakeCanvas(800, 600)
    mod.releaseWebglCanvasBackingWhileHidden(rebuiltCanvas, () => true, vi.fn(), undefined, {})
    FakeResizeObserver.instances.at(-1)!.trigger(rebuiltCanvas, 800, 600)
    await vi.advanceTimersByTimeAsync(35_000)
    expect(rebuiltCanvas.width).toBe(800)
    mod.stopReleasingWebglCanvasBacking(rebuiltCanvas)
    expect(parkVisibility.listeners.size).toBe(0)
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

    releaseMod.shrinkHiddenWebglAtlasTextures(addon)
    expect(texImage2D).toHaveBeenCalledTimes(1)
    expect(flush).toHaveBeenCalledTimes(1)
    expect(glyphRenderer._uploadedTextureCount).toBe(0)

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

  // #70364: a four-context limit evicted the next tab on every switch through seven terminals.
  it.each(['Windows', 'Linux'])('retains six panes on %s', async (userAgent) => {
    vi.stubGlobal('navigator', { userAgent })
    const control = await import('./pane-rendering-control')
    const older = Array.from({ length: 3 }, () => createFakePane())
    const newer = Array.from({ length: 3 }, () => createFakePane())
    control.suspendPaneManagerRendering(older, () => older, true, 'tab')
    control.suspendPaneManagerRendering(newer, () => newer, true, 'tab')
    expect(control.canLightResumePaneRendering((visit) => older.some(visit))).toBe(true)
    control.suspendPaneManagerRendering(older, () => older, true, { preserveOrderIfRetained: true })
    expect(older.every((pane) => !pane.webglAddon)).toBe(true)
    expect(control.canLightResumePaneRendering((visit) => newer.some(visit))).toBe(true)
    control.resumeLightTabPaneRendering(newer, newer)
  })

  it('enforces platform LRU cap, preserves order on worktree hide, protects DEC-2026 & destination reveal, and keeps floating tabs fast', async () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Electron',
      maxTouchPoints: 5
    })
    const control = await import('./pane-rendering-control')
    const owners = Array.from({ length: 6 }, (_, i) => ({
      owner: {},
      pane: createFakePane({ syncOutput: i === 0 })
    }))

    // Touch Mac (iPadOS) gets the non-macOS 4-context budget; floating tab mode still retains under cap.
    for (let i = 0; i < 4; i++) {
      const disposed = control.suspendPaneManagerRendering(
        owners[i].owner,
        () => [owners[i].pane],
        false,
        'tab'
      )
      expect(disposed).toBe(false)
      expect(owners[i].pane.webglAttachmentDeferred).toBe(true)
    }

    // Preparing destination (owners[1]) in layout effect before hiding owners[4] prevents evicting owners[1].
    control.preparePanesForVisibleLayout((visit) => Boolean(visit(owners[1].pane)), owners[1].owner)
    const disposed4 = control.suspendPaneManagerRendering(
      owners[4].owner,
      () => [owners[4].pane],
      true,
      'tab'
    )
    expect(disposed4).toBe(false)
    expect(owners[1].pane.webglAddon).not.toBeNull()
    expect(control.canLightResumePaneRendering((visit) => Boolean(visit(owners[1].pane)))).toBe(
      true
    )

    // Worktree leave preserves already-hidden tab LRU order; hiding owners[5] evicts non-DEC-2026 oldest (owners[2]), sparing DEC-2026 owners[0].
    control.suspendPaneManagerRendering(owners[0].owner, () => [owners[0].pane], true, {
      mode: 'full',
      preserveOrderIfRetained: true
    })
    control.suspendPaneManagerRendering(owners[5].owner, () => [owners[5].pane], true, 'tab')
    expect(owners[0].pane.webglAddon).not.toBeNull()
    expect(owners[2].pane.webglAddon).toBeNull()
    expect(control.canLightResumePaneRendering((visit) => Boolean(visit(owners[2].pane)))).toBe(
      false
    )

    // Floating panel minimize (mode='full', retainHiddenWebgl=false) still disposes immediately for reopen atlas rebuild.
    const floatMinDisposed = control.suspendPaneManagerRendering(
      owners[1].owner,
      () => [owners[1].pane],
      false,
      'full'
    )
    expect(floatMinDisposed).toBe(true)
    expect(owners[1].pane.webglAddon).toBeNull()

    // Light resume is rejected whenever any pane lacks WebGL (e.g. GPU disabled while hidden) so DomRenderer restores.
    expect(control.canLightResumePaneRendering((visit) => Boolean(visit(owners[1].pane)))).toBe(
      false
    )

    // Mixed WebGL + DOM split: DOM sibling stays intact (not blurred/detached) during tab switch while WebGL sibling is retained; ligature cache stays warm on retained tab switch.
    const mixedWebgl = createFakePane({ hasWebgl: true })
    const clearLigatures = vi.fn()
    Object.assign(mixedWebgl, { ligaturesAddon: { clearCache: clearLigatures } })
    const mixedDom = createFakePane({ hasWebgl: false })
    const mixedOwner = {}
    const { disposeWebgl } = await import('./pane-webgl-renderer')
    vi.mocked(disposeWebgl).mockClear()
    expect(
      control.suspendPaneManagerRendering(mixedOwner, () => [mixedWebgl, mixedDom], true, 'tab')
    ).toBe(false)
    expect(vi.mocked(disposeWebgl).mock.calls.some(([p]) => p === mixedDom)).toBe(false)
    expect(clearLigatures).not.toHaveBeenCalled()
    expect(mixedDom.terminal.blur).not.toHaveBeenCalled()
    expect(mixedWebgl.webglAddon).not.toBeNull()

    for (const entry of owners) {
      control.preparePanesForVisibleLayout((visit) => Boolean(visit(entry.pane)), entry.owner)
    }
    control.preparePanesForVisibleLayout((visit) => Boolean(visit(mixedWebgl)), mixedOwner)

    // Incoming non-DEC-2026 4-pane tab fails preflight alongside 1 protected DEC-2026 pane without evicting 3 ordinary siblings.
    const syncOne = { owner: {}, pane: createFakePane({ syncOutput: true }) }
    const ordinaryThree = Array.from({ length: 3 }, () => ({
      owner: {},
      pane: createFakePane({ syncOutput: false })
    }))
    const incomingFour = {
      owner: {},
      panes: Array.from({ length: 4 }, () => createFakePane({ syncOutput: false }))
    }
    expect(
      control.suspendPaneManagerRendering(syncOne.owner, () => [syncOne.pane], true, 'tab')
    ).toBe(false)
    for (const o of ordinaryThree) {
      expect(control.suspendPaneManagerRendering(o.owner, () => [o.pane], true, 'tab')).toBe(false)
    }
    expect(
      control.suspendPaneManagerRendering(incomingFour.owner, () => incomingFour.panes, true, 'tab')
    ).toBe(true)
    expect(syncOne.pane.webglAddon).not.toBeNull()
    expect(ordinaryThree.every((o) => o.pane.webglAddon !== null)).toBe(true)
    expect(incomingFour.panes.every((p) => p.webglAddon === null)).toBe(true)

    // DOM tab keeps its DomRenderer attached and unblurred on tab switch (protects pending/active DEC-2026 frames).
    const syncDom = createFakePane({ hasWebgl: false, syncOutput: true })
    vi.mocked(disposeWebgl).mockClear()
    expect(control.suspendPaneManagerRendering({}, () => [syncDom], true, 'tab')).toBe(false)
    expect(vi.mocked(disposeWebgl).mock.calls.some(([p]) => p === syncDom)).toBe(false)
    expect(syncDom.terminal.blur).not.toHaveBeenCalled()

    // Rejected oversized 5-pane WebGL tab detaches newly created fallback DOM renderers for all 5 panes.
    const rejectedFive = {
      owner: {},
      panes: Array.from({ length: 5 }, () => createFakePane({ syncOutput: false }))
    }
    vi.mocked(disposeWebgl).mockClear()
    expect(
      control.suspendPaneManagerRendering(rejectedFive.owner, () => rejectedFive.panes, true, 'tab')
    ).toBe(true)
    for (const p of rejectedFive.panes) {
      expect(disposeWebgl).toHaveBeenCalledWith(p, { detachDomRenderer: true })
    }

    // Oversized 5-pane tab with 1 DEC-2026 pane disposes the 4 ordinary panes and retains the synchronized pane.
    const oversized = {
      owner: {},
      panes: Array.from({ length: 5 }, (_, i) => createFakePane({ syncOutput: i === 2 }))
    }
    expect(
      control.suspendPaneManagerRendering(oversized.owner, () => oversized.panes, true, 'tab')
    ).toBe(false)
    expect(oversized.panes[2].webglAddon).not.toBeNull()
    expect(oversized.panes.filter((_, i) => i !== 2).every((p) => p.webglAddon === null)).toBe(true)
    control.preparePanesForVisibleLayout(
      (visit) => Boolean(visit(oversized.panes[2])),
      oversized.owner
    )

    // Mixed owners: tab A (1 DEC-2026 pane) + tab B (1 DEC-2026 + 3 ordinary panes) under 4-context cap strips 1 ordinary pane from B while keeping BOTH DEC-2026 panes intact.
    const tabA = { owner: {}, pane: createFakePane({ syncOutput: true }) }
    const tabB = {
      owner: {},
      panes: [
        createFakePane({ syncOutput: true }),
        createFakePane({ syncOutput: false }),
        createFakePane({ syncOutput: false }),
        createFakePane({ syncOutput: false })
      ]
    }
    control.preparePanesForVisibleLayout((visit) => Boolean(visit(syncOne.pane)), syncOne.owner)
    for (const o of ordinaryThree) {
      control.preparePanesForVisibleLayout((visit) => Boolean(visit(o.pane)), o.owner)
    }
    expect(control.suspendPaneManagerRendering(tabA.owner, () => [tabA.pane], true, 'tab')).toBe(
      false
    )
    expect(control.suspendPaneManagerRendering(tabB.owner, () => tabB.panes, true, 'tab')).toBe(
      false
    )
    expect(tabA.pane.webglAddon).not.toBeNull()
    expect(tabB.panes[0].webglAddon).not.toBeNull()
    expect(tabB.panes.filter((p) => p.webglAddon !== null)).toHaveLength(3)
    control.preparePanesForVisibleLayout((visit) => Boolean(visit(tabA.pane)), tabA.owner)
    control.preparePanesForVisibleLayout((visit) => Boolean(visit(tabB.panes[0])), tabB.owner)

    // Split DEC-2026 start marker across xterm writeBuffer chunks is detected across _bufferOffset.
    const splitSyncPane = createFakePane({ syncOutput: false })
    Object.assign(splitSyncPane.terminal, {
      _core: {
        _writeBuffer: {
          _writeBuffer: ['already parsed', '\x1b[?20', '26h\x1b[2J'],
          _bufferOffset: 1
        }
      }
    })
    const { isPaneHoldingSynchronizedFrame } = await import('./terminal-webgl-hidden-retention')
    expect(isPaneHoldingSynchronizedFrame(splitSyncPane)).toBe(true)

    // Partially parsed DEC-2026 prefix in xterm's parser (\x1b[?20 already consumed) + queued 26h\x1b[2J.
    const partialParserSync = createFakePane({ syncOutput: false })
    Object.assign(partialParserSync.terminal, {
      _core: {
        _inputHandler: {
          _parser: {
            currentState: 4,
            _collect: 63,
            _params: { length: 1, params: new Int32Array([20]) }
          }
        },
        _writeBuffer: { _writeBuffer: ['26h\x1b[2J'], _bufferOffset: 0 }
      }
    })
    expect(isPaneHoldingSynchronizedFrame(partialParserSync)).toBe(true)

    const partialParserNonSync = createFakePane({ syncOutput: false })
    Object.assign(partialParserNonSync.terminal, {
      _core: {
        _inputHandler: {
          _parser: {
            currentState: 4,
            _collect: 63,
            _params: { length: 1, params: new Int32Array([20]) }
          }
        },
        _writeBuffer: { _writeBuffer: ['04h'], _bufferOffset: 0 }
      }
    })
    expect(isPaneHoldingSynchronizedFrame(partialParserNonSync)).toBe(false)

    // Matches xterm decoder/parser invariants: BOM, split/invalid/surrogate UTF-8, DCS+ESC, multi-MiB linear fast-path, subparams, and 32-param cap.
    const syncCases: [unknown[], boolean][] = [
      [['\x1b[?25;2026h\x1b[2J'], true],
      [['\x1b[?2026:1h'], true],
      [[`\x1b[?${'25;'.repeat(32)}2026h`], false],
      [['\x1b[?2026h\x1b[2J', '\x1b[?2026l'], true],
      [['\x1b[?20\uFEFF26h'], true],
      [[new Uint8Array([0xc2]), new Uint8Array([0x9b, 0x3f, 0x32, 0x30, 0x32, 0x36, 0x68])], true],
      [[new Uint8Array([27, 91, 63, 50, 48, 255, 50, 54, 104])], true],
      [[Uint8Array.of(27, 91, 63, 50, 48, 237, 160, 128, 50, 54, 104)], true],
      [['\x1bPqfoo\x1b[\x00?2026h'], true],
      [[`${'a'.repeat(4 * 1024 * 1024)}\x1b[`, '?2026h'], true]
    ]
    for (const [chunks, expected] of syncCases) {
      const p = createFakePane({ syncOutput: false })
      Object.assign(p.terminal, {
        _core: { _writeBuffer: { _writeBuffer: chunks, _bufferOffset: 0 } }
      })
      expect(isPaneHoldingSynchronizedFrame(p)).toBe(expected)
    }

    const splitSubparamPane = createFakePane({ syncOutput: false })
    Object.assign(splitSubparamPane.terminal, {
      _core: {
        _inputHandler: {
          _parser: {
            currentState: 4,
            _collect: 63,
            _params: { length: 1, params: new Int32Array([2026]), _digitIsSub: true }
          }
        },
        _writeBuffer: { _writeBuffer: ['1;25h'], _bufferOffset: 0 }
      }
    })
    expect(isPaneHoldingSynchronizedFrame(splitSubparamPane)).toBe(true)

    // Large-write async pause scans undecoded tail at position + 131_072 (both pos=0 tail open and pos=131_072 closed prefix).
    const asyncPausedLargeOpen = createFakePane({ syncOutput: false })
    Object.assign(asyncPausedLargeOpen.terminal, {
      _core: {
        _writeBuffer: {
          _writeBuffer: [`${'\x1b]999;pause\x07'.padEnd(131_072, '\0')}\x1b[?2026h\x1b[2J`],
          _bufferOffset: 0,
          _isAwaitingAsyncHandler: true
        },
        _inputHandler: {
          _parseStack: { paused: true, decodedLength: 12, position: 0 },
          _parseBuffer: new Uint32Array(16),
          _parser: { currentState: 0, _parseStack: { state: 5, transition: 0, chunkPos: 11 } }
        }
      }
    })
    expect(isPaneHoldingSynchronizedFrame(asyncPausedLargeOpen)).toBe(true)

    const asyncPausedLargeClosed = createFakePane({ syncOutput: false })
    Object.assign(asyncPausedLargeClosed.terminal, {
      _core: {
        _writeBuffer: {
          _writeBuffer: [`${'\0'.repeat(131_072)}\x1b[?2026hhello\x1b[?2026l\x1b]999;pause\x07`],
          _bufferOffset: 0,
          _isAwaitingAsyncHandler: true
        },
        _inputHandler: {
          _parseStack: { paused: true, decodedLength: 33, position: 131_072 },
          _parseBuffer: new Uint32Array(40),
          _parser: { currentState: 0, _parseStack: { state: 5, transition: 0, chunkPos: 32 } }
        }
      }
    })
    expect(isPaneHoldingSynchronizedFrame(asyncPausedLargeClosed)).toBe(false)

    // Async OSC terminated by 0x1b restores ESCAPE so following [?2026h is detected.
    const asyncOscEscBuf = Uint32Array.from([...'\x1b[?2026h'].map((c) => c.charCodeAt(0)))
    const asyncOscEscPane = createFakePane({ syncOutput: false })
    Object.assign(asyncOscEscPane.terminal, {
      _core: {
        _writeBuffer: {
          _writeBuffer: ['\x1b]999;wait\x1b[?2026h'],
          _bufferOffset: 0,
          _isAwaitingAsyncHandler: true
        },
        _inputHandler: {
          _parseStack: { paused: true, decodedLength: asyncOscEscBuf.length, position: 0 },
          _parseBuffer: asyncOscEscBuf,
          _parser: { currentState: 0, _parseStack: { state: 5, transition: 0, chunkPos: 0 } }
        }
      }
    })
    expect(isPaneHoldingSynchronizedFrame(asyncOscEscPane)).toBe(true)

    // Early-exit preflight skips scanning both newer retained backlogs and incoming split backlogs when oldest idle pane covers overflow.
    let skippedCoreReads = 0
    const idleOldest = { owner: {}, pane: createFakePane({ syncOutput: false }) }
    const makeCountedOrdinary = () => {
      const pane = createFakePane({ syncOutput: false })
      Object.defineProperty(pane.terminal, '_core', {
        get: () => {
          skippedCoreReads += 1
          return { _writeBuffer: { _writeBuffer: ['heavy backlog'], _bufferOffset: 0 } }
        },
        configurable: true
      })
      return pane
    }
    const heavyNewer = Array.from({ length: 2 }, () => ({
      owner: {},
      pane: makeCountedOrdinary()
    }))
    control.suspendPaneManagerRendering(idleOldest.owner, () => [idleOldest.pane], true, 'tab')
    for (const h of heavyNewer) {
      control.suspendPaneManagerRendering(h.owner, () => [h.pane], true, 'tab')
    }
    const incomingSplit = {
      owner: {},
      panes: [createFakePane({ syncOutput: true }), makeCountedOrdinary()]
    }
    expect(
      control.suspendPaneManagerRendering(
        incomingSplit.owner,
        () => incomingSplit.panes,
        true,
        'tab'
      )
    ).toBe(false)
    expect(idleOldest.pane.webglAddon).toBeNull()
    expect(skippedCoreReads).toBe(0)
    control.preparePanesForVisibleLayout(
      (visit) => Boolean(visit(incomingSplit.panes[0])),
      incomingSplit.owner
    )
    for (const h of heavyNewer) {
      control.preparePanesForVisibleLayout((visit) => Boolean(visit(h.pane)), h.owner)
    }

    // Non-sync preserveOrderIfRetained keeps an already-hidden ordinary tab at its original oldest LRU slot so it evicts first.
    const ordA = { owner: {}, pane: createFakePane({ syncOutput: false }) }
    const ordB = { owner: {}, pane: createFakePane({ syncOutput: false }) }
    const ordC = { owner: {}, pane: createFakePane({ syncOutput: false }) }
    const ordD = { owner: {}, pane: createFakePane({ syncOutput: false }) }
    const ordE = { owner: {}, pane: createFakePane({ syncOutput: false }) }
    for (const o of [ordA, ordB, ordC, ordD]) {
      control.suspendPaneManagerRendering(o.owner, () => [o.pane], true, 'tab')
    }
    control.suspendPaneManagerRendering(ordA.owner, () => [ordA.pane], true, {
      mode: 'full',
      preserveOrderIfRetained: true
    })
    control.suspendPaneManagerRendering(ordE.owner, () => [ordE.pane], true, 'tab')
    expect(ordA.pane.webglAddon).toBeNull()
    expect(ordB.pane.webglAddon).not.toBeNull()
    for (const o of [ordB, ordC, ordD, ordE]) {
      control.preparePanesForVisibleLayout((visit) => Boolean(visit(o.pane)), o.owner)
    }

    // Individual sync-pane stripping: 4 sync panes in tab A + 1 incoming sync pane retains 3 from A + 1 from B (4/4 slots used).
    const syncFourA = {
      owner: {},
      panes: Array.from({ length: 4 }, () => createFakePane({ syncOutput: true }))
    }
    const syncOneB = { owner: {}, pane: createFakePane({ syncOutput: true }) }
    expect(
      control.suspendPaneManagerRendering(syncFourA.owner, () => syncFourA.panes, true, 'tab')
    ).toBe(false)
    expect(
      control.suspendPaneManagerRendering(syncOneB.owner, () => [syncOneB.pane], true, 'tab')
    ).toBe(false)
    expect(syncFourA.panes.filter((p) => p.webglAddon !== null)).toHaveLength(3)
    expect(syncOneB.pane.webglAddon).not.toBeNull()
    control.preparePanesForVisibleLayout(
      (visit) => Boolean(visit(syncFourA.panes[3])),
      syncFourA.owner
    )
    control.preparePanesForVisibleLayout((visit) => Boolean(visit(syncOneB.pane)), syncOneB.owner)

    // Oversized 5-pane all-sync tab retains 4 sync panes instead of disposing all 5.
    const fiveSync = {
      owner: {},
      panes: Array.from({ length: 5 }, () => createFakePane({ syncOutput: true }))
    }
    expect(
      control.suspendPaneManagerRendering(fiveSync.owner, () => fiveSync.panes, true, 'tab')
    ).toBe(false)
    expect(fiveSync.panes.filter((p) => p.webglAddon !== null)).toHaveLength(4)
    control.preparePanesForVisibleLayout(
      (visit) => Boolean(visit(fiveSync.panes[4])),
      fiveSync.owner
    )

    // Tab switches do not mutate cursorBlink (avoids WebGL setAtlas cell-model invalidation); full hides still park blink.
    const { suspendTerminalCursorBlink } =
      await import('../pane-focus/pane-cursor-blink-suspension')
    vi.mocked(suspendTerminalCursorBlink).mockClear()
    const tabBlinkPane = createFakePane({ hasWebgl: true })
    const tabBlinkOwner = {}
    control.suspendPaneManagerRendering(tabBlinkOwner, () => [tabBlinkPane], true, 'tab')
    expect(suspendTerminalCursorBlink).not.toHaveBeenCalled()
    control.suspendPaneManagerRendering(tabBlinkOwner, () => [tabBlinkPane], true, 'full')
    expect(suspendTerminalCursorBlink).toHaveBeenCalledWith(tabBlinkPane.terminal)
    control.preparePanesForVisibleLayout((visit) => Boolean(visit(tabBlinkPane)), tabBlinkOwner)

    // Mixed WebGL+DOM full worktree eviction detaches DOM siblings too, and floating minimize prunes stale owners.
    const mixedFullWebgl = createFakePane({ hasWebgl: true })
    const mixedFullDom = createFakePane({ hasWebgl: false })
    const mixedFullOwner = {}
    vi.mocked(disposeWebgl).mockClear()
    control.suspendPaneManagerRendering(
      mixedFullOwner,
      () => [mixedFullWebgl, mixedFullDom],
      true,
      'full'
    )
    const evictors = Array.from({ length: 4 }, () => ({
      owner: {},
      pane: createFakePane({ hasWebgl: true })
    }))
    for (const e of evictors) {
      control.suspendPaneManagerRendering(e.owner, () => [e.pane], true, 'tab')
    }
    expect(disposeWebgl).toHaveBeenCalledWith(mixedFullDom, { detachDomRenderer: true })
    for (const e of evictors) {
      control.preparePanesForVisibleLayout((visit) => Boolean(visit(e.pane)), e.owner)
    }

    // Rejected ordinary tab shares the predicate cache across tryRetain and caller retry (zero duplicate scans).
    let writeBufferReads = 0
    const countedPane = createFakePane({ syncOutput: false })
    Object.defineProperty(countedPane.terminal, '_core', {
      get: () => {
        writeBufferReads += 1
        return { _writeBuffer: { _writeBuffer: ['plain text'], _bufferOffset: 0 } }
      },
      configurable: true
    })
    const syncKeeper = { owner: {}, pane: createFakePane({ syncOutput: true }) }
    const ordinaryKeepers = Array.from({ length: 3 }, () => ({
      owner: {},
      pane: createFakePane({ syncOutput: false })
    }))
    control.suspendPaneManagerRendering(syncKeeper.owner, () => [syncKeeper.pane], true, 'tab')
    for (const k of ordinaryKeepers) {
      control.suspendPaneManagerRendering(k.owner, () => [k.pane], true, 'tab')
    }
    const rejectedFour = {
      owner: {},
      panes: [
        countedPane,
        createFakePane({ syncOutput: false }),
        createFakePane({ syncOutput: false }),
        createFakePane({ syncOutput: false })
      ]
    }
    expect(
      control.suspendPaneManagerRendering(rejectedFour.owner, () => rejectedFour.panes, true, 'tab')
    ).toBe(true)
    // _core is read once inside one isPaneHoldingSynchronizedFrame call, never repeated on rejection.
    expect(writeBufferReads).toBe(1)
    control.preparePanesForVisibleLayout(
      (visit) => Boolean(visit(syncKeeper.pane)),
      syncKeeper.owner
    )
    for (const k of ordinaryKeepers) {
      control.preparePanesForVisibleLayout((visit) => Boolean(visit(k.pane)), k.owner)
    }
  })

  it('suppresses WebGL renderRows while released and restores before reveal presentation', async () => {
    const releaseMod = await import('./terminal-webgl-hidden-canvas-release')
    const renderRows = vi.fn()
    const renderer = { renderRows }
    const addon = { _renderer: renderer }

    releaseMod.suppressWebglRendererWhileReleased(addon)
    renderer.renderRows(0, 23)
    expect(renderRows).not.toHaveBeenCalled()

    releaseMod.restoreWebglRendererAfterRelease(addon)
    renderer.renderRows(0, 23)
    expect(renderRows).toHaveBeenCalledWith(0, 23)
  })
})
