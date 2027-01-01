import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

type FakeStyle = {
  cssText: string
  width: string
  height: string
}

type FakeDomNode = {
  tagName: string
  style: FakeStyle
  parentNode: FakeDomNode | null
  parentElement: FakeDomNode | null
  children: FakeDomNode[]
  nextSibling: FakeDomNode | null
  isConnected: boolean
  getClientRects: () => { width: number; height: number }[]
  appendChild: (child: FakeDomNode) => FakeDomNode
  insertBefore: (child: FakeDomNode, before: FakeDomNode | null) => FakeDomNode
  remove: () => void
  width?: number
  height?: number
  ownerDocument?: unknown
}

function createFakeStyle(initialCssText = ''): FakeStyle {
  const parseProp = (css: string, prop: 'width' | 'height'): string => {
    const match = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`).exec(css)
    return match ? match[1].trim() : ''
  }
  let raw = initialCssText
  let width = parseProp(initialCssText, 'width')
  let height = parseProp(initialCssText, 'height')
  const rebuild = (): void => {
    const kept = raw
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s && !/^width\s*:/.test(s) && !/^height\s*:/.test(s))
    if (width) {
      kept.push(`width:${width}`)
    }
    if (height) {
      kept.push(`height:${height}`)
    }
    raw = kept.length > 0 ? `${kept.join(';')};` : ''
  }
  return {
    get cssText(): string {
      return raw
    },
    set cssText(next: string) {
      raw = next
      width = parseProp(next, 'width')
      height = parseProp(next, 'height')
    },
    get width(): string {
      return width
    },
    set width(next: string) {
      width = next
      rebuild()
    },
    get height(): string {
      return height
    },
    set height(next: string) {
      height = next
      rebuild()
    }
  }
}

function createFakeDomNode(tagName: string, bodyRoot?: FakeDomNode): FakeDomNode {
  const unlink = (child: FakeDomNode): void => {
    const prev = child.parentNode
    if (!prev) {
      return
    }
    const idx = prev.children.indexOf(child)
    if (idx !== -1) {
      prev.children.splice(idx, 1)
    }
    child.parentNode = null
  }
  const node: FakeDomNode = {
    tagName,
    style: createFakeStyle(),
    parentNode: null,
    get parentElement(): FakeDomNode | null {
      return node.parentNode
    },
    children: [],
    get isConnected(): boolean {
      let cur: FakeDomNode | null = node
      while (cur) {
        if (cur === bodyRoot) {
          return true
        }
        cur = cur.parentNode
      }
      return false
    },
    getClientRects(): { width: number; height: number }[] {
      // Simulate real Chromium layout: elements under display:none have 0 client rects, while elements in a fixed 1x1 sink on body have a 1x1 rect.
      let cur: FakeDomNode | null = node
      while (cur) {
        if (cur.style.cssText.includes('display:none')) {
          return []
        }
        cur = cur.parentNode
      }
      return node.isConnected ? [{ width: 1, height: 1 }] : []
    },
    get nextSibling(): FakeDomNode | null {
      const siblings = node.parentNode?.children
      const idx = siblings ? siblings.indexOf(node) : -1
      return siblings && idx !== -1 && idx + 1 < siblings.length ? siblings[idx + 1] : null
    },
    appendChild(child: FakeDomNode): FakeDomNode {
      return node.insertBefore(child, null)
    },
    insertBefore(child: FakeDomNode, before: FakeDomNode | null): FakeDomNode {
      unlink(child)
      const idx = before ? node.children.indexOf(before) : -1
      node.children.splice(idx === -1 ? node.children.length : idx, 0, child)
      child.parentNode = node
      return child
    },
    remove(): void {
      unlink(node)
    }
  }
  return node
}

type SharedDocumentFixture = {
  body: FakeDomNode
  doc: {
    hidden: boolean
    body: FakeDomNode
    createElement: (tag: string) => FakeDomNode
    defaultView: unknown
  }
  view: {
    document: unknown
    ResizeObserver: typeof FakeResizeObserver
    MutationObserver: typeof FakeMutationObserver
    setTimeout: typeof globalThis.setTimeout
    clearTimeout: typeof globalThis.clearTimeout
    requestAnimationFrame: (cb: () => void) => number
    cancelAnimationFrame: (id: number) => void
  }
  rafQueue: Map<number, () => void>
  runNextRaf: () => void
}

function createSharedDocumentFixture(options?: {
  documentHidden?: boolean
  throwOnRafCall?: number
}): SharedDocumentFixture {
  let nextRafId = 1
  let rafCalls = 0
  const rafQueue = new Map<number, () => void>()
  const body = createFakeDomNode('BODY')
  const doc: SharedDocumentFixture['doc'] = {
    hidden: options?.documentHidden === true,
    body,
    createElement: (tag: string) => createFakeDomNode(tag.toUpperCase(), body),
    defaultView: null
  }
  const view: SharedDocumentFixture['view'] = {
    document: doc,
    ResizeObserver: FakeResizeObserver,
    MutationObserver: FakeMutationObserver,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: (cb: () => void) => {
      rafCalls += 1
      if (options?.throwOnRafCall === rafCalls) {
        throw new Error('rAF unavailable')
      }
      const id = nextRafId++
      rafQueue.set(id, cb)
      return id
    },
    cancelAnimationFrame: (id: number) => {
      rafQueue.delete(id)
    }
  }
  doc.defaultView = view
  const runNextRaf = (): void => {
    const entries = Array.from(rafQueue.entries())
    rafQueue.clear()
    entries.forEach(([, cb]) => cb())
  }
  return { body, doc, view, rafQueue, runNextRaf }
}

function createFlushableCanvasFixture(options?: {
  sharedDoc?: SharedDocumentFixture
  alpha?: boolean
  contextLost?: boolean
  documentHidden?: boolean
  displayNoneParent?: boolean
  throwOnClear?: boolean
  throwOnRafCall?: number
  customFbo?: object | null
  rasterizerDiscard?: boolean
}) {
  const shared =
    options?.sharedDoc ??
    createSharedDocumentFixture({
      documentHidden: options?.documentHidden,
      throwOnRafCall: options?.throwOnRafCall
    })
  const width = 1280
  const height = 720
  const parent = createFakeDomNode('DIV', shared.body)
  if (options?.displayNoneParent) {
    parent.style.cssText = 'display:none;'
  }
  shared.body.appendChild(parent)
  const sibling = createFakeDomNode('DIV', shared.body)
  const canvasNode = createFakeDomNode('CANVAS', shared.body)
  canvasNode.width = width
  canvasNode.height = height
  canvasNode.style.cssText = 'width: 640px; height: 360px;'
  canvasNode.ownerDocument = shared.doc
  parent.appendChild(canvasNode)
  parent.appendChild(sibling)

  const glState = {
    viewport: [0, 0, width, height],
    clearColor: [0.2, 0.3, 0.4, 1],
    colorMask: [true, true, false, true],
    scissorTest: true,
    rasterizerDiscard: options?.rasterizerDiscard === true,
    drawFramebuffer: options?.customFbo ?? null
  }
  const clearCalls: {
    viewport: number[]
    clearColor: number[]
    colorMask: boolean[]
    scissorTest: boolean
    rasterizerDiscard: boolean
    drawFramebuffer: object | null
    canvasSize: [number, number]
  }[] = []
  const params: Record<number, () => unknown> = {
    0x0ba2: () => new Int32Array(glState.viewport),
    0x0c22: () => new Float32Array(glState.clearColor),
    0x0c23: () => [...glState.colorMask],
    0x8ca6: () => glState.drawFramebuffer
  }
  const setCap = (on: boolean) => (cap: number) => {
    if (cap === 0x0c11) {
      glState.scissorTest = on
    } else if (cap === 0x8c89) {
      glState.rasterizerDiscard = on
    }
  }
  const gl = {
    VIEWPORT: 0x0ba2,
    COLOR_CLEAR_VALUE: 0x0c22,
    COLOR_WRITEMASK: 0x0c23,
    SCISSOR_TEST: 0x0c11,
    RASTERIZER_DISCARD: 0x8c89,
    DRAW_FRAMEBUFFER: 0x8ca9,
    DRAW_FRAMEBUFFER_BINDING: 0x8ca6,
    COLOR_BUFFER_BIT: 0x4000,
    isContextLost: () => options?.contextLost === true,
    getContextAttributes: () => ({ alpha: options?.alpha !== false }),
    getParameter: (pname: number) => params[pname]?.() ?? null,
    isEnabled: (cap: number) => {
      if (cap === 0x0c11) {
        return glState.scissorTest
      }
      if (cap === 0x8c89) {
        return glState.rasterizerDiscard
      }
      return false
    },
    enable: setCap(true),
    disable: setCap(false),
    bindFramebuffer: (target: number, fb: object | null) => {
      if (target === 0x8ca9) {
        glState.drawFramebuffer = fb
      }
    },
    viewport: (x: number, y: number, w: number, h: number) => {
      glState.viewport = [x, y, w, h]
    },
    clearColor: (r: number, g: number, b: number, a: number) => {
      glState.clearColor = [r, g, b, a]
    },
    colorMask: (r: boolean, g: boolean, b: boolean, a: boolean) => {
      glState.colorMask = [r, g, b, a]
    },
    clear: vi.fn(() => {
      if (options?.throwOnClear) {
        throw new Error('GL clear failed')
      }
      clearCalls.push({
        viewport: [...glState.viewport],
        clearColor: [...glState.clearColor],
        colorMask: [...glState.colorMask],
        scissorTest: glState.scissorTest,
        rasterizerDiscard: glState.rasterizerDiscard,
        drawFramebuffer: glState.drawFramebuffer,
        canvasSize: [canvasNode.width ?? 0, canvasNode.height ?? 0]
      })
    }),
    flush: vi.fn()
  }
  const addon = {
    _renderer: {
      renderRows: vi.fn(),
      _gl: gl,
      _glyphRenderer: { value: { _atlasTextures: [], _uploadedTextureCount: 0 } }
    }
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture models the exact DOM canvas subset used by hidden backing release and front-buffer flush.
    canvas: canvasNode as unknown as HTMLCanvasElement,
    canvasNode,
    parent,
    sibling,
    body: shared.body,
    doc: shared.doc,
    gl,
    glState,
    clearCalls,
    addon,
    rafQueue: shared.rafQueue,
    runNextRaf: shared.runNextRaf
  }
}

async function startSuspendedFlushFixture(
  options?: Parameters<typeof createFlushableCanvasFixture>[0] & {
    canRelease?: () => boolean
    isVisible?: () => boolean
    restore?: (size: { width: number; height: number } | null) => void
    hooks?: (() => void) | undefined
    skipSuspend?: boolean
    skipInitialBox?: boolean
  }
) {
  const mod = await import('./terminal-webgl-hidden-canvas-release')
  const fixture = createFlushableCanvasFixture(options)
  const terminal = { modes: { synchronizedOutputMode: false } }
  const restore =
    options?.restore ??
    vi.fn((size: { width: number; height: number } | null) => {
      fixture.canvas.width = size?.width ?? 1280
      fixture.canvas.height = size?.height ?? 720
    })
  const baseHooks = mod.createHiddenWebglReleaseHooks(fixture.addon)
  mod.releaseWebglCanvasBackingWhileHidden(
    fixture.canvas,
    options?.canRelease ?? (() => true),
    restore,
    options?.hooks ?? {
      ...baseHooks,
      ...(options?.isVisible ? { isVisible: options.isVisible } : {})
    },
    terminal
  )
  if (!options?.skipInitialBox) {
    FakeResizeObserver.instances.at(-1)!.trigger(fixture.canvas, 1280, 720)
  }
  if (!options?.skipSuspend) {
    mod.setWebglPaneSuspended(terminal, true)
  }
  return { mod, fixture, terminal, restore }
}

describe('terminal WebGL hidden front-buffer flush invariants', () => {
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

  it('flushes hidden front buffer through a 1x1 transparent sink over two animation frames and restores DOM and GL state', async () => {
    const { mod, fixture, terminal, restore } = await startSuspendedFlushFixture()
    const baseBodyCount = fixture.body.children.length
    await vi.advanceTimersByTimeAsync(30_000)

    // Immediately after collapse, canvas is parked in a 1x1 fixed pointer-events:none sink (opacity default) and cleared transparently at 1x1.
    expect(fixture.body.children).toHaveLength(baseBodyCount + 1)
    const sink = fixture.body.children.at(-1)!
    expect(sink.children).toEqual([fixture.canvasNode])
    expect(sink.style.cssText).toContain('width:1px')
    expect(sink.style.cssText).toContain('height:1px')
    expect(sink.style.cssText).toContain('pointer-events:none')
    expect(sink.style.cssText).not.toContain('opacity:')
    expect(fixture.canvas.width).toBe(1)
    expect(fixture.canvas.height).toBe(1)
    expect(fixture.clearCalls).toEqual([
      {
        viewport: [0, 0, 1, 1],
        clearColor: [0, 0, 0, 0],
        colorMask: [true, true, true, true],
        scissorTest: false,
        rasterizerDiscard: false,
        drawFramebuffer: null,
        canvasSize: [1, 1]
      }
    ])
    expect(fixture.gl.flush).toHaveBeenCalledTimes(1)

    // GL state is restored immediately after gl.flush() so mid-flush calls never see mutated GL state.
    expect(fixture.glState.viewport).toEqual([0, 0, 1280, 720])
    expect(fixture.glState.clearColor).toEqual([
      Math.fround(0.2),
      Math.fround(0.3),
      Math.fround(0.4),
      1
    ])
    expect(fixture.glState.colorMask).toEqual([true, true, false, true])
    expect(fixture.glState.scissorTest).toBe(true)

    // Observers firing for the 1x1 sink box during flush must not trigger restore, zero the 1x1 canvas, or clobber lastDevicePixelSize.
    FakeResizeObserver.instances.at(-1)!.trigger(fixture.canvas, 2, 2)
    FakeMutationObserver.instances.at(-1)!.trigger()
    expect(restore).not.toHaveBeenCalled()
    expect([fixture.canvas.width, fixture.canvas.height]).toEqual([1, 1])

    // Frame 1 keeps the canvas in the sink so Viz completes the swap and returns the old front buffer on frame 2.
    fixture.runNextRaf()
    expect(fixture.body.children).toHaveLength(baseBodyCount + 1)
    expect(fixture.canvasNode.parentNode).toBe(sink)
    expect([fixture.canvas.width, fixture.canvas.height]).toEqual([1, 1])

    // Frame 2 restores inline style, original DOM slot before nextSibling, 0x0 size, and removes the sink.
    fixture.runNextRaf()
    expect(fixture.body.children).toHaveLength(baseBodyCount)
    expect(fixture.parent.children).toEqual([fixture.canvasNode, fixture.sibling])
    expect(fixture.canvasNode.style.cssText).toBe('width: 640px; height: 360px;')
    expect(fixture.canvas.width).toBe(0)
    expect(fixture.canvas.height).toBe(0)

    // Revealing after flush restores using the pre-flush 1280x720 box, not the 2x2 sink measurement.
    mod.setWebglPaneSuspended(terminal, false)
    expect(restore).toHaveBeenCalledWith({ width: 1280, height: 720 })
    mod.stopReleasingWebglCanvasBacking(fixture.canvas)
  })

  it('aborts an in-flight front-buffer flush synchronously when the pane is revealed mid-flush', async () => {
    const restoreObserved: {
      parentChildren: FakeDomNode[]
      cssText: string
      canvasSize: number[]
    } = { parentChildren: [], cssText: '', canvasSize: [-1, -1] }
    let ref: ReturnType<typeof createFlushableCanvasFixture> | null = null
    const restore = vi.fn((size: { width: number; height: number } | null) => {
      restoreObserved.parentChildren = [...ref!.parent.children]
      restoreObserved.cssText = ref!.canvasNode.style.cssText
      restoreObserved.canvasSize = [ref!.canvas.width, ref!.canvas.height]
      ref!.canvas.width = size?.width ?? 1280
      ref!.canvas.height = size?.height ?? 720
    })
    const { mod, fixture, terminal } = await startSuspendedFlushFixture({ restore })
    const baseBodyCount = fixture.body.children.length
    ref = fixture
    await vi.advanceTimersByTimeAsync(30_000)

    fixture.runNextRaf()
    expect(fixture.rafQueue.size).toBe(1)
    mod.setWebglPaneSuspended(terminal, false)

    expect(fixture.rafQueue.size).toBe(0)
    expect(fixture.body.children).toHaveLength(baseBodyCount)
    expect(restore).toHaveBeenCalledWith({ width: 1280, height: 720 })
    expect(restoreObserved).toEqual({
      parentChildren: [fixture.canvasNode, fixture.sibling],
      cssText: 'width: 640px; height: 360px;',
      canvasSize: [0, 0]
    })
    expect(fixture.glState.viewport).toEqual([0, 0, 1280, 720])
    expect(fixture.glState.scissorTest).toBe(true)
    mod.stopReleasingWebglCanvasBacking(fixture.canvas)
  })

  it('aborts an in-flight front-buffer flush synchronously when tracking stops on WebGL disposal', async () => {
    const { mod, fixture } = await startSuspendedFlushFixture()
    const baseBodyCount = fixture.body.children.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fixture.rafQueue.size).toBe(1)

    mod.stopReleasingWebglCanvasBacking(fixture.canvas)

    expect(fixture.rafQueue.size).toBe(0)
    expect(fixture.body.children).toHaveLength(baseBodyCount)
    expect(fixture.parent.children).toEqual([fixture.canvasNode, fixture.sibling])
    expect(fixture.canvasNode.style.cssText).toBe('width: 640px; height: 360px;')
    expect(fixture.canvas.width).toBe(0)
    expect(fixture.canvas.height).toBe(0)
    expect(fixture.glState.viewport).toEqual([0, 0, 1280, 720])
    expect(fixture.glState.scissorTest).toBe(true)
  })

  it('defers front-buffer flush while the window is hidden and runs it once the window returns visible for still-hidden panes', async () => {
    const { mod, fixture } = await startSuspendedFlushFixture()
    const baseBodyCount = fixture.body.children.length

    parkVisibility.visible = false
    fixture.doc.hidden = true
    parkVisibility.listeners.forEach((listener) => listener())
    await vi.advanceTimersByTimeAsync(30_000)

    expect([fixture.canvas.width, fixture.canvas.height]).toEqual([0, 0])
    expect(fixture.body.children).toHaveLength(baseBodyCount)
    expect(fixture.rafQueue.size).toBe(0)
    expect(fixture.clearCalls).toHaveLength(0)

    // Window recovers visible even if Chromium leaves document.hidden stale true on macOS wake: flush still runs.
    parkVisibility.visible = true
    parkVisibility.listeners.forEach((listener) => listener())

    expect(fixture.body.children).toHaveLength(baseBodyCount + 1)
    expect([fixture.canvas.width, fixture.canvas.height]).toEqual([1, 1])
    expect(fixture.clearCalls).toHaveLength(1)

    fixture.runNextRaf()
    fixture.runNextRaf()
    expect(fixture.body.children).toHaveLength(baseBodyCount)
    expect(fixture.parent.children).toEqual([fixture.canvasNode, fixture.sibling])
    expect([fixture.canvas.width, fixture.canvas.height]).toEqual([0, 0])
    mod.stopReleasingWebglCanvasBacking(fixture.canvas)
  })

  it('does not re-trigger front-buffer flush on hidden canvas regrowth after flush already completed, and re-arms after reveal', async () => {
    const { mod, fixture, terminal } = await startSuspendedFlushFixture()
    const baseBodyCount = fixture.body.children.length
    await vi.advanceTimersByTimeAsync(30_000)

    expect(fixture.clearCalls).toHaveLength(1)
    fixture.runNextRaf()
    fixture.runNextRaf()
    expect(fixture.body.children).toHaveLength(baseBodyCount)
    expect(fixture.canvas.width).toBe(0)

    fixture.canvas.width = 1600
    fixture.canvas.height = 900
    FakeMutationObserver.instances.at(-1)!.trigger()
    expect([fixture.canvas.width, fixture.canvas.height]).toEqual([0, 0])
    expect(fixture.body.children).toHaveLength(baseBodyCount)
    expect(fixture.rafQueue.size).toBe(0)
    expect(fixture.clearCalls).toHaveLength(1)

    mod.setWebglPaneSuspended(terminal, false)
    expect(fixture.canvas.width).toBe(1280)
    mod.setWebglPaneSuspended(terminal, true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fixture.body.children).toHaveLength(baseBodyCount + 1)
    expect(fixture.clearCalls).toHaveLength(2)
    fixture.runNextRaf()
    fixture.runNextRaf()
    expect(fixture.body.children).toHaveLength(baseBodyCount)
    expect(fixture.canvas.width).toBe(0)
    mod.stopReleasingWebglCanvasBacking(fixture.canvas)
  })

  it('skips front-buffer flush cleanly when WebGL context is absent, lost, or opaque (alpha: false)', async () => {
    const absentRelease = vi.fn()
    const cases = [
      { hooks: absentRelease, assertExtra: () => expect(absentRelease).toHaveBeenCalledTimes(1) },
      { contextLost: true },
      { alpha: false }
    ]
    for (const c of cases) {
      const { mod, fixture } = await startSuspendedFlushFixture(c)
      const baseBodyCount = fixture.body.children.length
      await vi.advanceTimersByTimeAsync(30_000)
      expect([fixture.canvas.width, fixture.canvas.height]).toEqual([0, 0])
      expect(fixture.body.children).toHaveLength(baseBodyCount)
      expect(fixture.clearCalls).toHaveLength(0)
      expect(fixture.parent.children).toEqual([fixture.canvasNode, fixture.sibling])
      c.assertExtra?.()
      mod.stopReleasingWebglCanvasBacking(fixture.canvas)
    }
  })

  it('guards reconcileVisibleCanvasBox, mid-flush hidden syncs, and staggered restore vetoes against the 1x1 sink box', async () => {
    // 1. display:none pane mid-flush: syncHiddenState must not misread the 1x1 sink rect as visible.
    const hidden = await startSuspendedFlushFixture({
      displayNoneParent: true,
      skipSuspend: true,
      skipInitialBox: true
    })
    await vi.advanceTimersByTimeAsync(30_000)
    expect([hidden.fixture.canvas.width, hidden.fixture.canvas.height]).toEqual([1, 1])
    hidden.mod.setWebglPaneSuspended(hidden.terminal, false)
    expect(hidden.restore).not.toHaveBeenCalled()
    expect([hidden.fixture.canvas.width, hidden.fixture.canvas.height]).toEqual([1, 1])

    // 2. Another still-hidden flag update mid-flush must NOT zero canvas.width to 0 before Viz commits.
    hidden.mod.setWebglChatCoverOccluded(hidden.terminal, true)
    expect([hidden.fixture.canvas.width, hidden.fixture.canvas.height]).toEqual([1, 1])
    hidden.fixture.runNextRaf()
    hidden.fixture.runNextRaf()
    expect([hidden.fixture.canvas.width, hidden.fixture.canvas.height]).toEqual([0, 0])
    expect(hidden.fixture.parent.children).toEqual([
      hidden.fixture.canvasNode,
      hidden.fixture.sibling
    ])
    hidden.mod.stopReleasingWebglCanvasBacking(hidden.fixture.canvas)

    // 2b. Revealing a display:none pane (removing display:none from parent + setWebglPaneSuspended(false)) mid-flush aborts synchronously before first paint.
    const revealedDisplayNone = await startSuspendedFlushFixture({
      displayNoneParent: true,
      skipInitialBox: true
    })
    const revealBaseBody = revealedDisplayNone.fixture.body.children.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect([
      revealedDisplayNone.fixture.canvas.width,
      revealedDisplayNone.fixture.canvas.height
    ]).toEqual([1, 1])
    revealedDisplayNone.fixture.parent.style.cssText = 'display:flex;'
    revealedDisplayNone.mod.setWebglPaneSuspended(revealedDisplayNone.terminal, false)
    expect(revealedDisplayNone.restore).toHaveBeenCalledTimes(1)
    expect(revealedDisplayNone.fixture.rafQueue.size).toBe(0)
    expect(revealedDisplayNone.fixture.body.children).toHaveLength(revealBaseBody)
    expect(revealedDisplayNone.fixture.parent.children).toEqual([
      revealedDisplayNone.fixture.canvasNode,
      revealedDisplayNone.fixture.sibling
    ])
    revealedDisplayNone.mod.stopReleasingWebglCanvasBacking(revealedDisplayNone.fixture.canvas)

    // 3. canRelease() flipping false mid-flush cancels the flush synchronously before enqueuing staggered restore.
    let allowRelease = true
    const prewarm = await startSuspendedFlushFixture({
      canRelease: () => allowRelease,
      isVisible: () => false
    })
    const baseBodyCount = prewarm.fixture.body.children.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(prewarm.fixture.body.children).toHaveLength(baseBodyCount + 1)
    allowRelease = false
    prewarm.mod.setWebglChatCoverOccluded(prewarm.terminal, true)
    expect(prewarm.fixture.body.children).toHaveLength(baseBodyCount)
    expect(prewarm.fixture.parent.children).toEqual([
      prewarm.fixture.canvasNode,
      prewarm.fixture.sibling
    ])
    expect([prewarm.fixture.canvas.width, prewarm.fixture.canvas.height]).toEqual([0, 0])
    prewarm.mod.stopReleasingWebglCanvasBacking(prewarm.fixture.canvas)
  })

  it('preserves mid-flush handleResize viewport/CSS, resets custom FBO/rasterizer-discard, rolls back on errors, flushes laid-out hidden panes on window return, and ref-counts a shared sink', async () => {
    // 1. Mid-flush handleResize viewport & CSS + custom FBO + RASTERIZER_DISCARD.
    const customFbo = { id: 'fbo-1' }
    const resized = await startSuspendedFlushFixture({
      customFbo,
      rasterizerDiscard: true
    })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(resized.fixture.clearCalls[0]?.drawFramebuffer).toBeNull()
    expect(resized.fixture.clearCalls[0]?.rasterizerDiscard).toBe(false)
    expect(resized.fixture.glState.drawFramebuffer).toBe(customFbo)
    expect(resized.fixture.glState.rasterizerDiscard).toBe(true)

    // Simulate xterm handleResize() updating viewport & inline CSS width/height mid-flush.
    resized.fixture.gl.viewport(0, 0, 1600, 900)
    resized.fixture.canvasNode.style.width = '800px'
    resized.fixture.canvasNode.style.height = '450px'
    resized.fixture.runNextRaf()
    resized.fixture.runNextRaf()
    expect(resized.fixture.glState.viewport).toEqual([0, 0, 1600, 900])
    expect(resized.fixture.canvasNode.style.width).toBe('800px')
    expect(resized.fixture.canvasNode.style.height).toBe('450px')
    resized.mod.stopReleasingWebglCanvasBacking(resized.fixture.canvas)

    // 2. Throwing gl.clear or rAF rolls back canvas, sink, and GL state cleanly.
    for (const opts of [{ throwOnClear: true }, { throwOnRafCall: 1 }, { throwOnRafCall: 2 }]) {
      const failing = await startSuspendedFlushFixture(opts)
      const baseBodyCount = failing.fixture.body.children.length
      await vi.advanceTimersByTimeAsync(30_000)
      if (opts.throwOnRafCall === 2) {
        failing.fixture.runNextRaf()
      }
      expect(failing.fixture.body.children).toHaveLength(baseBodyCount)
      expect(failing.fixture.parent.children).toEqual([
        failing.fixture.canvasNode,
        failing.fixture.sibling
      ])
      expect([failing.fixture.canvas.width, failing.fixture.canvas.height]).toEqual([0, 0])
      expect(failing.fixture.glState.viewport).toEqual([0, 0, 1280, 720])
      expect(failing.fixture.glState.scissorTest).toBe(true)
      failing.mod.stopReleasingWebglCanvasBacking(failing.fixture.canvas)
    }

    // 3. Laid-out hidden pane (isVisible: () => false, deadline === null) runs deferred flush when window returns visible.
    const laidOut = await startSuspendedFlushFixture({
      isVisible: () => false,
      skipSuspend: true
    })
    const laidOutBase = laidOut.fixture.body.children.length
    parkVisibility.visible = false
    parkVisibility.listeners.forEach((listener) => listener())
    await vi.advanceTimersByTimeAsync(30_000)
    expect(laidOut.fixture.clearCalls).toHaveLength(0)
    parkVisibility.visible = true
    parkVisibility.listeners.forEach((listener) => listener())
    expect(laidOut.fixture.body.children).toHaveLength(laidOutBase + 1)
    expect(laidOut.fixture.clearCalls).toHaveLength(1)
    laidOut.fixture.runNextRaf()
    laidOut.fixture.runNextRaf()
    expect(laidOut.fixture.body.children).toHaveLength(laidOutBase)
    // Frame 2 return to laid-out opacity:0 parent can trigger xterm ResizeObserver regrowth; syncHiddenState must re-zero it without re-flushing.
    laidOut.fixture.canvas.width = 1280
    laidOut.fixture.canvas.height = 720
    FakeMutationObserver.instances.at(-1)!.trigger()
    expect([laidOut.fixture.canvas.width, laidOut.fixture.canvas.height]).toEqual([0, 0])
    expect(laidOut.fixture.clearCalls).toHaveLength(1)
    laidOut.mod.stopReleasingWebglCanvasBacking(laidOut.fixture.canvas)

    // 4. Shared Document sink stays mounted while a second overlapping flush is still in flight.
    const sharedDoc = createSharedDocumentFixture()
    const first = await startSuspendedFlushFixture({ sharedDoc })
    const second = await startSuspendedFlushFixture({ sharedDoc, skipSuspend: true })
    const sharedBase = sharedDoc.body.children.length
    await vi.advanceTimersByTimeAsync(30_000)
    // First canvas is on frame 1 while second canvas starts flushing.
    sharedDoc.runNextRaf()
    second.mod.setWebglPaneSuspended(second.terminal, true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(sharedDoc.body.children).toHaveLength(sharedBase + 1)
    const sharedSink = sharedDoc.body.children.at(-1)!
    expect(sharedSink.children).toEqual([first.fixture.canvasNode, second.fixture.canvasNode])
    // Frame 2 finishes first canvas, but sink MUST stay mounted in body for second canvas!
    sharedDoc.runNextRaf()
    expect(sharedDoc.body.children).toHaveLength(sharedBase + 1)
    expect(sharedSink.children).toEqual([second.fixture.canvasNode])
    // Next frame finishes second canvas and removes the shared sink.
    sharedDoc.runNextRaf()
    expect(sharedDoc.body.children).toHaveLength(sharedBase)
    first.mod.stopReleasingWebglCanvasBacking(first.fixture.canvas)
    second.mod.stopReleasingWebglCanvasBacking(second.fixture.canvas)
  })
})
