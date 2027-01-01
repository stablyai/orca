import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const parkVisibility = {
  visible: true,
  listeners: new Set<() => void>()
}

vi.mock('@/lib/window-activity/window-park-visibility', () => ({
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

type FakeStyle = { cssText: string; width: string; height: string }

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
    const match = new RegExp(`(?:^|;)\\s*${prop}\\s*:([^;]+)`).exec(css)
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
    const idx = prev ? prev.children.indexOf(child) : -1
    if (prev && idx !== -1) {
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

function createFlushableCanvasFixture(options?: {
  devicePixelRatio?: number
  displayNoneParent?: boolean
}) {
  let nextRafId = 1
  const rafQueue = new Map<number, () => void>()
  const body = createFakeDomNode('BODY')
  const doc: {
    hidden: boolean
    body: FakeDomNode
    createElement: (tag: string) => FakeDomNode
    defaultView: unknown
  } = {
    hidden: false,
    body,
    createElement: (tag: string) => createFakeDomNode(tag.toUpperCase(), body),
    defaultView: null
  }
  const view = {
    document: doc,
    devicePixelRatio: options?.devicePixelRatio ?? 1,
    ResizeObserver: FakeResizeObserver,
    MutationObserver: FakeMutationObserver,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: (cb: () => void) => {
      const id = nextRafId++
      rafQueue.set(id, cb)
      return id
    },
    cancelAnimationFrame: (id: number) => {
      rafQueue.delete(id)
    }
  }
  doc.defaultView = view

  const width = 1280
  const height = 720
  const parent = createFakeDomNode('DIV', body)
  if (options?.displayNoneParent) {
    parent.style.cssText = 'display:none;'
  }
  body.appendChild(parent)
  const sibling = createFakeDomNode('DIV', body)
  const canvasNode = createFakeDomNode('CANVAS', body)
  canvasNode.width = width
  canvasNode.height = height
  canvasNode.style.cssText = 'width: 640px; height: 360px;'
  canvasNode.ownerDocument = doc
  parent.appendChild(canvasNode)
  parent.appendChild(sibling)

  const glState = {
    viewport: [0, 0, width, height],
    clearColor: [0.2, 0.3, 0.4, 1],
    colorMask: [true, true, false, true],
    scissorTest: true
  }
  const clearCalls: {
    viewport: number[]
    clearColor: number[]
    colorMask: boolean[]
    scissorTest: boolean
    canvasSize: [number, number]
  }[] = []
  const params: Record<number, () => unknown> = {
    0x0ba2: () => new Int32Array(glState.viewport),
    0x0c22: () => new Float32Array(glState.clearColor),
    0x0c23: () => [...glState.colorMask]
  }
  const gl = {
    VIEWPORT: 0x0ba2,
    COLOR_CLEAR_VALUE: 0x0c22,
    COLOR_WRITEMASK: 0x0c23,
    SCISSOR_TEST: 0x0c11,
    COLOR_BUFFER_BIT: 0x4000,
    isContextLost: () => false,
    getContextAttributes: () => ({ alpha: true }),
    getParameter: (pname: number) => params[pname]?.() ?? null,
    isEnabled: (cap: number) => (cap === 0x0c11 ? glState.scissorTest : false),
    enable: (cap: number) => {
      if (cap === 0x0c11) {
        glState.scissorTest = true
      }
    },
    disable: (cap: number) => {
      if (cap === 0x0c11) {
        glState.scissorTest = false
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
      clearCalls.push({
        viewport: [...glState.viewport],
        clearColor: [...glState.clearColor],
        colorMask: [...glState.colorMask],
        scissorTest: glState.scissorTest,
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
  const runNextRaf = (): void => {
    const entries = Array.from(rafQueue.entries())
    rafQueue.clear()
    entries.forEach(([, cb]) => cb())
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture models the exact DOM canvas subset used by hidden backing release and front-buffer flush.
    canvas: canvasNode as unknown as HTMLCanvasElement,
    canvasNode,
    parent,
    sibling,
    body,
    doc,
    view,
    gl,
    glState,
    clearCalls,
    addon,
    rafQueue,
    runNextRaf
  }
}

async function startSuspendedFlushFixture(options?: {
  devicePixelRatio?: number
  displayNoneParent?: boolean
  skipInitialBox?: boolean
  restore?: (size: { width: number; height: number } | null) => void
}) {
  const mod = await import('./terminal-webgl-hidden-canvas-release')
  const fixture = createFlushableCanvasFixture(options)
  const terminal = { modes: { synchronizedOutputMode: false } }
  const restore =
    options?.restore ??
    vi.fn((size: { width: number; height: number } | null) => {
      fixture.canvas.width = size?.width ?? 1280
      fixture.canvas.height = size?.height ?? 720
    })
  mod.releaseWebglCanvasBackingWhileHidden(
    fixture.canvas,
    () => true,
    restore,
    mod.createHiddenWebglReleaseHooks(fixture.addon),
    terminal
  )
  if (!options?.skipInitialBox) {
    FakeResizeObserver.instances.at(-1)!.trigger(fixture.canvas, 1280, 720)
  }
  mod.setWebglPaneSuspended(terminal, true)
  return { mod, fixture, terminal, restore }
}

// Guards #100751: hidden WebGL front_color_buffer_ 1x1 transparent flush contract and mid-flush races.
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

  it('flushes hidden front buffer through a 1x1 transparent sink over two frames and ignores 1x1 sink observers', async () => {
    const { mod, fixture, terminal, restore } = await startSuspendedFlushFixture()
    const baseBodyCount = fixture.body.children.length
    await vi.advanceTimersByTimeAsync(30_000)

    expect(fixture.body.children).toHaveLength(baseBodyCount + 1)
    const sink = fixture.body.children.at(-1)!
    expect(sink.children).toEqual([fixture.canvasNode])
    expect(sink.style.cssText).not.toContain('opacity:')
    expect(fixture.clearCalls).toEqual([
      {
        viewport: [0, 0, 1, 1],
        clearColor: [0, 0, 0, 0],
        colorMask: [true, true, true, true],
        scissorTest: false,
        canvasSize: [1, 1]
      }
    ])
    expect(fixture.gl.flush).toHaveBeenCalledTimes(1)
    expect(fixture.glState.viewport).toEqual([0, 0, 1280, 720])
    expect(fixture.glState.scissorTest).toBe(true)

    // Observers firing for the 1x1 sink box during flush must not trigger restore, zero the canvas, or overwrite lastDevicePixelSize.
    FakeResizeObserver.instances.at(-1)!.trigger(fixture.canvas, 2, 2)
    FakeMutationObserver.instances.at(-1)!.trigger()
    expect(restore).not.toHaveBeenCalled()
    expect([fixture.canvas.width, fixture.canvas.height]).toEqual([1, 1])

    fixture.runNextRaf()
    expect(fixture.canvasNode.parentNode).toBe(sink)
    fixture.runNextRaf()
    expect(fixture.body.children).toHaveLength(baseBodyCount)
    expect(fixture.parent.children).toEqual([fixture.canvasNode, fixture.sibling])
    expect(fixture.canvasNode.style.cssText).toBe('width: 640px; height: 360px;')
    expect([fixture.canvas.width, fixture.canvas.height]).toEqual([0, 0])

    mod.setWebglPaneSuspended(terminal, false)
    expect(restore).toHaveBeenCalledWith({ width: 1280, height: 720 })
    mod.stopReleasingWebglCanvasBacking(fixture.canvas)
  })

  it('aborts an in-flight front-buffer flush synchronously when revealed mid-flush (including display:none panes)', async () => {
    let observedBeforeRestore: {
      parentChildren: FakeDomNode[]
      cssText: string
      canvasSize: number[]
    } | null = null
    let ref: ReturnType<typeof createFlushableCanvasFixture> | null = null
    const restore = vi.fn((size: { width: number; height: number } | null) => {
      observedBeforeRestore = {
        parentChildren: [...ref!.parent.children],
        cssText: ref!.canvasNode.style.cssText,
        canvasSize: [ref!.canvas.width, ref!.canvas.height]
      }
      ref!.canvas.width = size?.width ?? 1280
      ref!.canvas.height = size?.height ?? 720
    })
    const { mod, fixture, terminal } = await startSuspendedFlushFixture({ restore })
    const baseBodyCount = fixture.body.children.length
    ref = fixture
    await vi.advanceTimersByTimeAsync(30_000)

    fixture.runNextRaf()
    mod.setWebglPaneSuspended(terminal, false)
    expect(fixture.rafQueue.size).toBe(0)
    expect(fixture.body.children).toHaveLength(baseBodyCount)
    expect(restore).toHaveBeenCalledWith({ width: 1280, height: 720 })
    expect(observedBeforeRestore).toEqual({
      parentChildren: [fixture.canvasNode, fixture.sibling],
      cssText: 'width: 640px; height: 360px;',
      canvasSize: [0, 0]
    })
    mod.stopReleasingWebglCanvasBacking(fixture.canvas)

    // Removing display:none from a hidden parent and revealing mid-flush also aborts synchronously before first paint.
    const hidden = await startSuspendedFlushFixture({
      displayNoneParent: true,
      skipInitialBox: true
    })
    const hiddenBase = hidden.fixture.body.children.length
    await vi.advanceTimersByTimeAsync(30_000)
    hidden.fixture.parent.style.cssText = 'display:flex;'
    hidden.mod.setWebglPaneSuspended(hidden.terminal, false)
    expect(hidden.restore).toHaveBeenCalledTimes(1)
    expect(hidden.fixture.rafQueue.size).toBe(0)
    expect(hidden.fixture.body.children).toHaveLength(hiddenBase)
    expect(hidden.fixture.parent.children).toEqual([
      hidden.fixture.canvasNode,
      hidden.fixture.sibling
    ])
    hidden.mod.stopReleasingWebglCanvasBacking(hidden.fixture.canvas)
  })

  it('aborts an in-flight front-buffer flush synchronously when tracking stops on WebGL disposal', async () => {
    const { mod, fixture } = await startSuspendedFlushFixture()
    const baseBodyCount = fixture.body.children.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fixture.rafQueue.size).toBe(1)

    // Even if backing grew mid-flush before disposal, cleanup(false) must not retry on a disposed canvas.
    fixture.canvas.width = 1280
    mod.stopReleasingWebglCanvasBacking(fixture.canvas)

    expect(fixture.rafQueue.size).toBe(0)
    expect(fixture.clearCalls).toHaveLength(1)
    expect(fixture.body.children).toHaveLength(baseBodyCount)
    expect(fixture.parent.children).toEqual([fixture.canvasNode, fixture.sibling])
    expect(fixture.canvasNode.style.cssText).toBe('width: 640px; height: 360px;')
    expect([fixture.canvas.width, fixture.canvas.height]).toEqual([0, 0])
  })

  it('defers front-buffer flush while the window is hidden and runs it once the window returns visible', async () => {
    const { mod, fixture } = await startSuspendedFlushFixture()
    const baseBodyCount = fixture.body.children.length

    parkVisibility.visible = false
    fixture.doc.hidden = true
    parkVisibility.listeners.forEach((listener) => listener())
    await vi.advanceTimersByTimeAsync(30_000)

    expect([fixture.canvas.width, fixture.canvas.height]).toEqual([0, 0])
    expect(fixture.body.children).toHaveLength(baseBodyCount)
    expect(fixture.clearCalls).toHaveLength(0)

    // Window recovers visible even if Chromium leaves document.hidden stale true on macOS wake.
    parkVisibility.visible = true
    parkVisibility.listeners.forEach((listener) => listener())
    expect(fixture.body.children).toHaveLength(baseBodyCount + 1)
    expect(fixture.clearCalls).toHaveLength(1)

    // If the window hides again mid-flush, cleanup(false) must NOT mark flushed so the next wake completes it.
    parkVisibility.visible = false
    parkVisibility.listeners.forEach((listener) => listener())
    expect(fixture.body.children).toHaveLength(baseBodyCount)
    expect([fixture.canvas.width, fixture.canvas.height]).toEqual([0, 0])

    parkVisibility.visible = true
    parkVisibility.listeners.forEach((listener) => listener())
    expect(fixture.clearCalls).toHaveLength(2)

    fixture.runNextRaf()
    fixture.runNextRaf()
    expect(fixture.body.children).toHaveLength(baseBodyCount)
    expect(fixture.parent.children).toEqual([fixture.canvasNode, fixture.sibling])
    expect([fixture.canvas.width, fixture.canvas.height]).toEqual([0, 0])
    mod.stopReleasingWebglCanvasBacking(fixture.canvas)
  })

  it('does not mark flushed and retries once when canvas backing grows mid-flush, preserves mid-flush resize state, and accepts Retina 2x2/3x3 backing', async () => {
    // 1. Fractional Retina DPR 1.5 -> limit Math.ceil(1.5) + 1 = 3: width-only 4x1 triggers retry; 3x3 completes; 0 DPR falls back to 1 (limit 2).
    const { mod, fixture, terminal } = await startSuspendedFlushFixture({ devicePixelRatio: 1.5 })
    const baseBodyCount = fixture.body.children.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fixture.clearCalls).toHaveLength(1)

    // Mid-flush resize / display-scale change updates GL viewport, inline CSS size, and grows width alone to 4 (> 3).
    fixture.runNextRaf()
    fixture.gl.viewport(0, 0, 1600, 900)
    fixture.canvasNode.style.width = '800px'
    fixture.canvasNode.style.height = '450px'
    fixture.canvas.width = 4
    fixture.canvas.height = 1
    fixture.runNextRaf()

    expect(fixture.glState.viewport).toEqual([0, 0, 1600, 900])
    expect(fixture.clearCalls).toHaveLength(2)
    expect(fixture.body.children).toHaveLength(baseBodyCount + 1)
    expect([fixture.canvas.width, fixture.canvas.height]).toEqual([1, 1])

    // Exact boundary 3x3 (within Math.ceil(1.5) + 1 = 3) completes and marks flushed.
    fixture.runNextRaf()
    fixture.canvas.width = 3
    fixture.canvas.height = 3
    fixture.runNextRaf()
    expect(fixture.body.children).toHaveLength(baseBodyCount)
    expect(fixture.parent.children).toEqual([fixture.canvasNode, fixture.sibling])
    expect(fixture.canvasNode.style.width).toBe('800px')
    expect(fixture.canvasNode.style.height).toBe('450px')
    expect([fixture.canvas.width, fixture.canvas.height]).toEqual([0, 0])

    // Subsequent regrowth after completed flush re-zeroes without starting another flush.
    fixture.canvas.width = 1280
    fixture.canvas.height = 720
    FakeMutationObserver.instances.at(-1)!.trigger()
    expect([fixture.canvas.width, fixture.canvas.height]).toEqual([0, 0])
    expect(fixture.clearCalls).toHaveLength(2)

    // Revealing resets flush & retry budget so the next hide cycle flushes again (dpr=1.5 Attempt 1 accepts 3x3; dpr=0 fallback accepts 2x2).
    mod.setWebglPaneSuspended(terminal, false)
    mod.setWebglPaneSuspended(terminal, true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fixture.clearCalls).toHaveLength(3)
    fixture.runNextRaf()
    fixture.canvas.width = 3
    fixture.canvas.height = 3
    fixture.runNextRaf()
    expect(fixture.clearCalls).toHaveLength(3)

    fixture.view.devicePixelRatio = 0
    mod.setWebglPaneSuspended(terminal, false)
    mod.setWebglPaneSuspended(terminal, true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fixture.clearCalls).toHaveLength(4)
    fixture.runNextRaf()
    fixture.canvas.width = 2
    fixture.canvas.height = 2
    fixture.runNextRaf()
    expect(fixture.clearCalls).toHaveLength(4)
    expect(fixture.body.children).toHaveLength(baseBodyCount)
    mod.stopReleasingWebglCanvasBacking(fixture.canvas)

    // 2. Continuous height-only regrowth on both attempts exhausts retry budget across async MutationObserver and ResizeObserver deliveries.
    const looping = await startSuspendedFlushFixture({ devicePixelRatio: 2 })
    const loopBase = looping.fixture.body.children.length
    await vi.advanceTimersByTimeAsync(30_000)
    looping.fixture.runNextRaf()
    looping.fixture.canvas.width = 1
    looping.fixture.canvas.height = 720
    looping.fixture.runNextRaf()
    expect(looping.fixture.clearCalls).toHaveLength(2)
    looping.fixture.runNextRaf()
    looping.fixture.canvas.width = 1
    looping.fixture.canvas.height = 720
    looping.fixture.runNextRaf()
    // Simulate real DOM MutationObserver microtask & ResizeObserver after Attempt 2 zeroes and re-inserts the canvas.
    FakeMutationObserver.instances.at(-1)!.trigger()
    FakeResizeObserver.instances.at(-1)!.trigger(looping.fixture.canvas, 1280, 720)
    expect(looping.fixture.clearCalls).toHaveLength(2)
    expect(looping.fixture.body.children).toHaveLength(loopBase)
    expect(looping.fixture.parent.children).toEqual([
      looping.fixture.canvasNode,
      looping.fixture.sibling
    ])
    expect([looping.fixture.canvas.width, looping.fixture.canvas.height]).toEqual([0, 0])
    // Revealing after retry exhaustion resets the retry counter so a subsequent hide cycle can flush again.
    looping.mod.setWebglPaneSuspended(looping.terminal, false)
    looping.mod.setWebglPaneSuspended(looping.terminal, true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(looping.fixture.clearCalls).toHaveLength(3)
    looping.mod.stopReleasingWebglCanvasBacking(looping.fixture.canvas)
  })
})
