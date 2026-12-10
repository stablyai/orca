// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalPaneLayoutNode } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { serializePaneTree } from '@/components/terminal-pane/layout/terminal-layout-dom-serialization'
import type { PaneManagerHost } from '../pane-manager-host'
import type { ManagedPaneInternal } from '../pane-manager-types'
import { createManagedPaneDivider, createPaneDragCallbacks } from '../pane-manager-drag-wiring'
import { createDragReorderState, handlePaneDrop } from './pane-drag-reorder'
import { applyPaneLayoutGeometry } from './pane-layout-geometry-apply'
import { clearPendingReparentBatch } from './pane-reparent-reattach'
import { applyPaneFlexStyle, applyPaneRootFillStyle } from './pane-tree-ops'
import { attachWebgl } from '../terminal-rendering/pane-webgl-renderer'

let webglCreateCount = 0
let webglDisposeCount = 0
const webglCreatesByPaneId = new Map<number, number>()
const webglDisposesByPaneId = new Map<number, number>()

class FakeWebglAddon {
  paneId: number | null = null
  onContextLoss = vi.fn()
  onAddTextureAtlasCanvas = vi.fn()
  onChangeTextureAtlas = vi.fn()
  clearTextureAtlas = vi.fn()
  dispose = vi.fn(() => {
    webglDisposeCount += 1
    if (this.paneId !== null) {
      webglDisposesByPaneId.set(this.paneId, (webglDisposesByPaneId.get(this.paneId) ?? 0) + 1)
    }
  })

  constructor() {
    webglCreateCount += 1
  }
}

vi.mock('../terminal-rendering/terminal-webgl-addon-loader', () => ({
  getTerminalWebglAddonConstructor: () => FakeWebglAddon,
  primeTerminalWebglAddon: () => Promise.resolve(),
  rearmTerminalWebglAddonLoad: () => {},
  setTerminalWebglAddonLoadHandlers: () => {}
}))

vi.mock('../terminal-rendering/terminal-webgl-atlas-integrity', () => ({
  verifyPaneWebglAtlasIntegrity: () => {}
}))

vi.mock('../terminal-rendering/terminal-webgl-atlas-memory-rebuild', () => ({
  handleTerminalWebglAtlasPage: () => {},
  noteTerminalWebglAtlasChange: () => {},
  trackTerminalWebglAtlasPane: () => {},
  untrackTerminalWebglAtlasPane: () => {}
}))

vi.mock('../terminal-rendering/terminal-webgl-atlas-change-hints', () => ({
  requestAtlasChangeIntegrityCheck: () => {}
}))

vi.mock('../terminal-rendering/terminal-symbols-font', () => ({
  watchTerminalSymbolsFontLoad: () => {}
}))

const L0 = '00000000-0000-4000-8000-000000000000'
const LA = '00000000-0000-4000-8000-000000000001'
const LB = '00000000-0000-4000-8000-000000000002'
const LC = '00000000-0000-4000-8000-000000000003'
const LD = '00000000-0000-4000-8000-000000000004'
const LE = '00000000-0000-4000-8000-000000000005'
const LF = '00000000-0000-4000-8000-000000000006'
const LG = '00000000-0000-4000-8000-000000000007'
const ALL_FUZZ_LEAF_IDS = [L0, LA, LB, LC, LD, LE, LF, LG]

const leaf = (leafId: string): TerminalPaneLayoutNode => ({ type: 'leaf', leafId })
const split = (
  direction: 'vertical' | 'horizontal',
  first: TerminalPaneLayoutNode,
  second: TerminalPaneLayoutNode,
  ratio?: number
): TerminalPaneLayoutNode => ({
  type: 'split',
  direction,
  first,
  second,
  ...(ratio !== undefined ? { ratio } : {})
})

type TestHarness = {
  root: HTMLDivElement
  host: PaneManagerHost
  panesByLeafId: Map<string, ManagedPaneInternal>
  pendingFrames: FrameRequestCallback[]
  flushFrames: () => void
  onLayoutChanged: ReturnType<typeof vi.fn>
  setActiveLeaf: (leafId: string | null) => void
  getScrollState: (leafId: string) => { viewportY: number; baseY: number }
  setScrollState: (leafId: string, viewportY: number, baseY: number) => void
  focusLeaf: (leafId: string) => HTMLTextAreaElement
}

function resetWebglCounters(): void {
  webglCreateCount = 0
  webglDisposeCount = 0
  webglCreatesByPaneId.clear()
  webglDisposesByPaneId.clear()
}

function makeFakePane(
  id: number,
  leafId: string,
  scrollByLeaf: Map<string, { viewportY: number; baseY: number }>
): ManagedPaneInternal {
  const container = document.createElement('div')
  container.className = 'pane'
  container.dataset.paneId = String(id)
  container.dataset.leafId = leafId
  const textarea = document.createElement('textarea')
  textarea.className = 'xterm-helper-textarea'
  container.appendChild(textarea)

  const rect: DOMRect = {
    width: 400,
    height: 300,
    top: 0,
    left: 0,
    right: 400,
    bottom: 300,
    x: 0,
    y: 0,
    toJSON: () => ({})
  }
  container.getBoundingClientRect = () => rect

  const scroll = { viewportY: 100, baseY: 100 }
  scrollByLeaf.set(leafId, scroll)

  // Simulate Chromium resetting viewport scrollTop on DOM detach/reinsert.
  const origRemove = container.remove.bind(container)
  container.remove = () => {
    scroll.viewportY = 0
    origRemove()
  }

  const terminal = {
    cols: 80,
    rows: 24,
    element: container,
    buffer: {
      get active() {
        return {
          type: 'normal' as const,
          get viewportY() {
            return scroll.viewportY
          },
          get baseY() {
            return scroll.baseY
          },
          cursorY: 0,
          getLine: () => undefined
        }
      }
    },
    loadAddon: vi.fn((addon: FakeWebglAddon) => {
      addon.paneId = id
      webglCreatesByPaneId.set(id, (webglCreatesByPaneId.get(id) ?? 0) + 1)
    }),
    refresh: vi.fn(),
    resize: vi.fn(),
    scrollToBottom: vi.fn(() => {
      scroll.viewportY = scroll.baseY
    }),
    scrollToLine: vi.fn((line: number) => {
      scroll.viewportY = Math.max(0, Math.min(line, scroll.baseY))
    }),
    scrollLines: vi.fn((delta: number) => {
      scroll.viewportY = Math.max(0, Math.min(scroll.viewportY + delta, scroll.baseY))
    }),
    registerMarker: vi.fn((offset: number) => {
      const targetLine = scroll.baseY + offset
      return {
        line: targetLine,
        isDisposed: false,
        dispose() {
          this.isDisposed = true
        }
      }
    })
  }

  const fitAddon = {
    proposeDimensions: vi.fn(() => ({ cols: 80, rows: 24 })),
    fit: vi.fn()
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test constructs minimal ManagedPaneInternal with real DOM and WebGL/fit fields.
  return {
    id,
    leafId,
    stablePaneId: leafId,
    container,
    xtermContainer: container,
    terminal,
    fitAddon,
    terminalGpuAcceleration: 'on',
    gpuRenderingEnabled: true,
    webglAttachmentDeferred: false,
    webglDisabledAfterContextLoss: false,
    webglAttachFailedSinceRecovery: false,
    hasComplexScriptOutput: false,
    webglAddon: null,
    ligaturesAddon: null,
    imageAddon: null,
    fitResizeObserver: null,
    pendingObservedFitRafId: null,
    imeCandidateAnchorCleanup: null,
    pendingSplitScrollState: null,
    debugLabel: null
  } as unknown as ManagedPaneInternal
}

function buildDomFromLayout(
  node: TerminalPaneLayoutNode,
  panesByLeafId: Map<string, ManagedPaneInternal>,
  host: PaneManagerHost,
  isRoot: boolean
): HTMLElement {
  if (node.type === 'leaf') {
    const el = panesByLeafId.get(node.leafId)!.container
    if (isRoot) {
      applyPaneRootFillStyle(el)
    } else {
      applyPaneFlexStyle(el)
    }
    return el
  }
  const isVertical = node.direction === 'vertical'
  const splitEl = document.createElement('div')
  splitEl.className = `pane-split ${isVertical ? 'is-vertical' : 'is-horizontal'}`
  splitEl.style.display = 'flex'
  splitEl.style.flexDirection = isVertical ? 'row' : 'column'
  if (isRoot) {
    applyPaneRootFillStyle(splitEl)
  } else {
    splitEl.style.flex = '1 1 0%'
    splitEl.style.minWidth = '0'
    splitEl.style.minHeight = '0'
    splitEl.style.overflow = 'hidden'
  }
  const divider = host.createDivider(isVertical)
  const firstEl = buildDomFromLayout(node.first, panesByLeafId, host, false)
  const secondEl = buildDomFromLayout(node.second, panesByLeafId, host, false)
  const ratio = node.ratio !== undefined && node.ratio > 0 && node.ratio < 1 ? node.ratio : 0.5
  firstEl.style.flex = `${ratio} 1 0%`
  secondEl.style.flex = `${1 - ratio} 1 0%`
  splitEl.append(firstEl, divider, secondEl)
  return splitEl
}

function collectLeafIds(node: TerminalPaneLayoutNode, out: string[] = []): string[] {
  if (node.type === 'leaf') {
    out.push(node.leafId)
  } else {
    collectLeafIds(node.first, out)
    collectLeafIds(node.second, out)
  }
  return out
}

function createHarness(
  initialLayout: TerminalPaneLayoutNode,
  existingRoot?: HTMLDivElement
): TestHarness {
  const root = existingRoot ?? document.createElement('div')
  root.innerHTML = ''
  if (!root.isConnected) {
    document.body.appendChild(root)
  }

  const panes = new Map<number, ManagedPaneInternal>()
  const panesByLeafId = new Map<string, ManagedPaneInternal>()
  const scrollByLeaf = new Map<string, { viewportY: number; baseY: number }>()
  const pendingFrames: FrameRequestCallback[] = []
  const onLayoutChanged = vi.fn()
  let activePaneId: number | null = 1

  const leafIds = collectLeafIds(initialLayout)
  leafIds.forEach((leafId, index) => {
    const pane = makeFakePane(index + 1, leafId, scrollByLeaf)
    panes.set(pane.id, pane)
    panesByLeafId.set(leafId, pane)
  })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test provides the exact PaneManagerHost surface used by geometry apply and tree moves.
  const host = {
    panes,
    root,
    dragState: createDragReorderState(),
    options: {
      onLayoutChanged,
      linkOpenHint: () => ''
    },
    getActivePaneId: () => activePaneId,
    getStyleOptions: () => ({}),
    isDestroyed: () => false,
    isRenderingSuspended: () => false,
    createDivider: (isVertical: boolean) => createManagedPaneDivider(host, isVertical),
    getDragCallbacks: () => createPaneDragCallbacks(host),
    requestPaneReparentFrame: (callback: FrameRequestCallback) => {
      pendingFrames.push(callback)
    }
  } as unknown as PaneManagerHost

  root.appendChild(buildDomFromLayout(initialLayout, panesByLeafId, host, true))
  for (const pane of panes.values()) {
    attachWebgl(pane)
  }
  resetWebglCounters()

  return {
    root,
    host,
    panesByLeafId,
    pendingFrames,
    flushFrames: () => {
      while (pendingFrames.length > 0) {
        const batch = pendingFrames.splice(0)
        for (const cb of batch) {
          cb(performance.now())
        }
      }
    },
    onLayoutChanged,
    setActiveLeaf: (leafId) => {
      activePaneId = leafId ? (panesByLeafId.get(leafId)?.id ?? null) : null
    },
    getScrollState: (leafId) => ({ ...scrollByLeaf.get(leafId)! }),
    setScrollState: (leafId, viewportY, baseY) => {
      const s = scrollByLeaf.get(leafId)!
      s.viewportY = viewportY
      s.baseY = baseY
    },
    focusLeaf: (leafId) => {
      const textarea = panesByLeafId
        .get(leafId)!
        .container.querySelector<HTMLTextAreaElement>('textarea')
      if (!textarea) {
        throw new Error(`Missing textarea for leaf ${leafId}`)
      }
      textarea.focus()
      return textarea
    }
  }
}

function assertValidDomTree(root: HTMLElement, expected: TerminalPaneLayoutNode): void {
  expect(root.childElementCount).toBe(1)
  const top = root.firstElementChild
  if (!(top instanceof HTMLElement)) {
    throw new Error('Expected HTMLElement as root child')
  }
  expect(top.style.position).toBe('absolute')
  expect(top.style.inset).toBe('0')
  expect(serializePaneTree(top)).toEqual(expected)

  const checkSplit = (el: HTMLElement): void => {
    if (!el.classList.contains('pane-split')) {
      return
    }
    const children = Array.from(el.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement
    )
    expect(children.length).toBe(3)
    const [first, divider, second] = children
    const isVertical = el.classList.contains('is-vertical')
    expect(divider.classList.contains('pane-divider')).toBe(true)
    expect(divider.classList.contains(isVertical ? 'is-vertical' : 'is-horizontal')).toBe(true)
    expect(first.style.minWidth).toBe('0')
    expect(second.style.minWidth).toBe('0')
    checkSplit(first)
    checkSplit(second)
  }
  checkSplit(top)
}

describe('movePanesToMatchTree minimal reconciliation and single WebGL reattach', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    resetWebglCounters()
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('leaves untouched subtrees in place and creates WebGL at most once per moved pane on 5-pane moves', () => {
    const initial = split(
      'vertical',
      leaf(L0),
      split(
        'vertical',
        split('horizontal', leaf(LA), leaf(LD)),
        split('horizontal', leaf(LB), leaf(LC))
      )
    )
    const harness = createHarness(initial)
    harness.setActiveLeaf(LA)

    // Move 1 (rig movePane D left of A): H(A, D) -> V(D, A); P0 and H(B, C) are untouched, A stays stationary.
    const afterMove1 = split(
      'vertical',
      leaf(L0),
      split(
        'vertical',
        split('vertical', leaf(LD), leaf(LA)),
        split('horizontal', leaf(LB), leaf(LC))
      )
    )
    const detachSpy = new Map<string, number>()
    for (const [leafId, pane] of harness.panesByLeafId) {
      const prevRemove = pane.container.remove.bind(pane.container)
      pane.container.remove = () => {
        detachSpy.set(leafId, (detachSpy.get(leafId) ?? 0) + 1)
        prevRemove()
      }
    }

    expect(applyPaneLayoutGeometry(harness.host, afterMove1, true)).toBe(true)
    assertValidDomTree(harness.root, afterMove1)
    expect(harness.onLayoutChanged).not.toHaveBeenCalled()

    // No synchronous WebGL rebuild during applyPaneLayoutGeometry; one coalesced rAF scheduled.
    expect(webglCreateCount).toBe(0)
    expect(harness.pendingFrames).toHaveLength(1)

    // Flush the single reparent frame: only the 1 moved pane (LD) recreates WebGL, exactly once.
    harness.flushFrames()
    expect(webglCreateCount).toBe(1)
    expect(webglDisposeCount).toBe(1)
    expect(webglCreatesByPaneId.get(harness.panesByLeafId.get(LD)!.id)).toBe(1)
    for (const stationaryLeaf of [L0, LA, LB, LC]) {
      expect(webglCreatesByPaneId.get(harness.panesByLeafId.get(stationaryLeaf)!.id) ?? 0).toBe(0)
      expect(detachSpy.get(stationaryLeaf) ?? 0).toBe(0)
      expect(harness.panesByLeafId.get(stationaryLeaf)!.webglAddon).not.toBeNull()
    }
    expect(harness.panesByLeafId.get(LD)!.webglAddon).not.toBeNull()

    // Move 2 (rig movePane C top of B): H(B, C) -> H(C, B); only 1 pane moves and creates WebGL once.
    resetWebglCounters()
    harness.setActiveLeaf(LB)
    const afterMove2 = split(
      'vertical',
      leaf(L0),
      split(
        'vertical',
        split('vertical', leaf(LD), leaf(LA)),
        split('horizontal', leaf(LC), leaf(LB))
      )
    )

    expect(applyPaneLayoutGeometry(harness.host, afterMove2, true)).toBe(true)
    assertValidDomTree(harness.root, afterMove2)
    expect(webglCreateCount).toBe(0)
    expect(harness.pendingFrames).toHaveLength(1)

    harness.flushFrames()
    expect(webglCreateCount).toBe(1)
    expect(webglDisposeCount).toBe(1)
    expect(webglCreatesByPaneId.get(harness.panesByLeafId.get(LC)!.id)).toBe(1)
    expect(harness.panesByLeafId.get(LC)!.webglAddon).not.toBeNull()
  })

  it('keeps stationary subtrees untouched on cross-subtree moves and subtree swaps', () => {
    // Cross-subtree move: V(H(A, D), H(B, C)) -> V(A, H(V(B, D), C)); C stays untouched, A/B/D each rebuild once.
    const crossInitial = split(
      'vertical',
      split('horizontal', leaf(LA), leaf(LD)),
      split('horizontal', leaf(LB), leaf(LC))
    )
    const crossTarget = split(
      'vertical',
      leaf(LA),
      split('horizontal', split('vertical', leaf(LB), leaf(LD)), leaf(LC))
    )
    const crossHarness = createHarness(crossInitial)
    expect(applyPaneLayoutGeometry(crossHarness.host, crossTarget, true)).toBe(true)
    assertValidDomTree(crossHarness.root, crossTarget)
    expect(crossHarness.pendingFrames).toHaveLength(1)
    expect(webglCreateCount).toBe(0)

    crossHarness.flushFrames()
    expect(webglCreateCount).toBe(3)
    expect(webglCreatesByPaneId.get(crossHarness.panesByLeafId.get(LC)!.id) ?? 0).toBe(0)
    for (const movedLeaf of [LA, LB, LD]) {
      expect(webglCreatesByPaneId.get(crossHarness.panesByLeafId.get(movedLeaf)!.id)).toBe(1)
      expect(crossHarness.panesByLeafId.get(movedLeaf)!.webglAddon).not.toBeNull()
    }

    // Subtree swap: V(H(A, B), C) -> V(C, H(A, B)); entire H(A, B) subtree stays untouched, only C rebuilds once.
    resetWebglCounters()
    const swapInitial = split('vertical', split('horizontal', leaf(LA), leaf(LB)), leaf(LC))
    const swapTarget = split('vertical', leaf(LC), split('horizontal', leaf(LA), leaf(LB)))
    const swapHarness = createHarness(swapInitial)

    expect(applyPaneLayoutGeometry(swapHarness.host, swapTarget, true)).toBe(true)
    assertValidDomTree(swapHarness.root, swapTarget)
    swapHarness.flushFrames()
    expect(webglCreateCount).toBe(1)
    expect(webglCreatesByPaneId.get(swapHarness.panesByLeafId.get(LC)!.id)).toBe(1)
    expect(webglCreatesByPaneId.get(swapHarness.panesByLeafId.get(LA)!.id) ?? 0).toBe(0)
    expect(webglCreatesByPaneId.get(swapHarness.panesByLeafId.get(LB)!.id) ?? 0).toBe(0)
  })

  it('matches full-recompute topology and ratios across arbitrary tree transitions', () => {
    const transitions: [string, TerminalPaneLayoutNode, TerminalPaneLayoutNode][] = [
      [
        'nested swap with custom ratios',
        split('vertical', split('horizontal', leaf(LA), leaf(LB), 0.3), leaf(LC), 0.6),
        split('vertical', split('horizontal', leaf(LC), leaf(LA), 0.7), leaf(LB), 0.4)
      ],
      [
        'depth shift of all leaves',
        split('vertical', split('horizontal', leaf(LA), leaf(LB)), leaf(LC)),
        split('horizontal', leaf(LA), split('vertical', leaf(LB), leaf(LC), 0.35), 0.65)
      ],
      [
        '5-pane deep reshuffle with ratios',
        split(
          'vertical',
          split('horizontal', leaf(LA), split('vertical', leaf(LB), leaf(LC))),
          split('horizontal', leaf(LD), leaf(LE))
        ),
        split(
          'horizontal',
          split('vertical', leaf(LE), leaf(LA), 0.25),
          split('vertical', leaf(LC), split('horizontal', leaf(LD), leaf(LB), 0.75), 0.4),
          0.6
        )
      ]
    ]

    for (const [, before, after] of transitions) {
      resetWebglCounters()
      const harness = createHarness(before)
      expect(applyPaneLayoutGeometry(harness.host, after, true)).toBe(true)
      assertValidDomTree(harness.root, after)
      expect(harness.onLayoutChanged).not.toHaveBeenCalled()
      harness.flushFrames()
      for (const pane of harness.host.panes.values()) {
        expect(pane.webglAddon).not.toBeNull()
        expect(webglCreatesByPaneId.get(pane.id) ?? 0).toBeLessThanOrEqual(1)
      }
    }
  })

  it('coalesces two rapid moves before rAF so a moved pane still reattaches WebGL once', () => {
    const initial = split('vertical', split('horizontal', leaf(LA), leaf(LD)), leaf(LB))
    const move1 = split('vertical', split('vertical', leaf(LD), leaf(LA)), leaf(LB))
    const move2 = split('vertical', leaf(LA), split('horizontal', leaf(LB), leaf(LD)))

    const harness = createHarness(initial)
    harness.setActiveLeaf(LA)

    expect(applyPaneLayoutGeometry(harness.host, move1, true)).toBe(true)
    expect(applyPaneLayoutGeometry(harness.host, move2, true)).toBe(true)
    assertValidDomTree(harness.root, move2)
    expect(harness.pendingFrames).toHaveLength(1)
    expect(webglCreateCount).toBe(0)

    harness.flushFrames()
    // LD moved twice before rAF; it must still get WebGL back exactly once (not 0 and not 2).
    expect(webglCreatesByPaneId.get(harness.panesByLeafId.get(LD)!.id)).toBe(1)
    expect(harness.panesByLeafId.get(LD)!.webglAddon).not.toBeNull()
    for (const pane of harness.host.panes.values()) {
      expect(pane.webglAddon).not.toBeNull()
      expect(webglCreatesByPaneId.get(pane.id) ?? 0).toBeLessThanOrEqual(1)
    }
  })

  it('preserves focus and scroll position across moves', () => {
    // 1. Sibling swap keeps the focused pane stationary so focus never blurs.
    const swapInitial = split('horizontal', leaf(LA), leaf(LD))
    const swapTarget = split('vertical', leaf(LD), leaf(LA))
    const swapHarness = createHarness(swapInitial)
    const focusedA = swapHarness.focusLeaf(LA)
    swapHarness.setScrollState(LD, 42, 100)

    expect(applyPaneLayoutGeometry(swapHarness.host, swapTarget, true)).toBe(true)
    expect(document.activeElement).toBe(focusedA)
    // LD was moved (detaching reset its viewportY to 0); reparent rAF restores line 42.
    expect(swapHarness.getScrollState(LD).viewportY).toBe(0)
    swapHarness.flushFrames()
    expect(swapHarness.getScrollState(LD).viewportY).toBe(42)
    expect(document.activeElement).toBe(focusedA)

    // 2. Cross-subtree move restores focus on a moved pane and restores scrollback.
    const crossInitial = split('vertical', split('horizontal', leaf(LA), leaf(LD)), leaf(LB))
    const crossTarget = split('vertical', leaf(LA), split('horizontal', leaf(LB), leaf(LD)))
    const crossHarness = createHarness(crossInitial)
    const focusedD = crossHarness.focusLeaf(LD)
    crossHarness.setScrollState(LD, 35, 100)

    expect(applyPaneLayoutGeometry(crossHarness.host, crossTarget, true)).toBe(true)
    expect(document.activeElement).toBe(focusedD)
    crossHarness.flushFrames()
    expect(crossHarness.getScrollState(LD).viewportY).toBe(35)
    expect(document.activeElement).toBe(focusedD)
  })

  it('rejects leaf mismatches unchanged and skips reshaping zoomed layouts', () => {
    const initial = split('vertical', leaf(LA), leaf(LB))
    const harness = createHarness(initial)

    // Leaf mismatch rejected without touching DOM or WebGL.
    expect(applyPaneLayoutGeometry(harness.host, split('vertical', leaf(LA), leaf(LC)), true)).toBe(
      false
    )
    assertValidDomTree(harness.root, initial)
    expect(webglCreateCount).toBe(0)
    expect(webglDisposeCount).toBe(0)

    // Zoomed layout (hidden sibling) skips reshaping even with followFrameTree=true.
    harness.panesByLeafId.get(LB)!.container.style.display = 'none'
    expect(applyPaneLayoutGeometry(harness.host, split('vertical', leaf(LB), leaf(LA)), true)).toBe(
      false
    )
    expect(webglCreateCount).toBe(0)
    expect(webglDisposeCount).toBe(0)
  })

  it('creates WebGL at most once per moved pane in switch-off handlePaneDrop (insertPaneNextTo)', () => {
    const initial = split('vertical', split('horizontal', leaf(LA), leaf(LD)), leaf(LB))
    const harness = createHarness(initial)
    const paneD = harness.panesByLeafId.get(LD)!
    const paneB = harness.panesByLeafId.get(LB)!

    handlePaneDrop(
      paneD.id,
      paneB.id,
      'bottom',
      harness.host.dragState,
      harness.host.getDragCallbacks()
    )
    expect(webglCreateCount).toBe(0)
    expect(harness.pendingFrames).toHaveLength(1)

    harness.flushFrames()
    // Source (LD) and target (LB) each rebuild WebGL once (not twice); LA stays untouched.
    expect(webglCreateCount).toBe(2)
    expect(webglCreatesByPaneId.get(paneD.id)).toBe(1)
    expect(webglCreatesByPaneId.get(paneB.id)).toBe(1)
    expect(webglCreatesByPaneId.get(harness.panesByLeafId.get(LA)!.id) ?? 0).toBe(0)
  })

  it('preserves focus for source, source-sibling, target, and unrelated panes on switch-off handlePaneDrop', () => {
    const cases: ['source' | 'sourceSibling' | 'target' | 'other', string][] = [
      ['source', LD],
      ['sourceSibling', LA],
      ['target', LB],
      ['other', LC]
    ]
    for (const [label, focusedLeaf] of cases) {
      resetWebglCounters()
      const initial = split(
        'vertical',
        split('horizontal', leaf(LA), leaf(LD)),
        split('horizontal', leaf(LB), leaf(LC))
      )
      const harness = createHarness(initial)
      const focusedTextarea = harness.focusLeaf(focusedLeaf)
      const paneD = harness.panesByLeafId.get(LD)!
      const paneB = harness.panesByLeafId.get(LB)!

      handlePaneDrop(
        paneD.id,
        paneB.id,
        'bottom',
        harness.host.dragState,
        harness.host.getDragCallbacks()
      )
      expect(document.activeElement, `${label} immediately after drop`).toBe(focusedTextarea)
      harness.flushFrames()
      expect(document.activeElement, `${label} after reparent frame`).toBe(focusedTextarea)
      expect(webglCreatesByPaneId.get(paneD.id)).toBe(1)
      expect(webglCreatesByPaneId.get(paneB.id)).toBe(1)
      harness.root.remove()
    }
  })

  it('clears pending reparent batch on destroy so a reused root schedules future WebGL reattaches', () => {
    const sharedRoot = document.createElement('div')
    document.body.appendChild(sharedRoot)

    const initial = split('horizontal', leaf(LA), leaf(LD))
    const moved = split('vertical', leaf(LD), leaf(LA))
    const first = createHarness(initial, sharedRoot)
    first.setActiveLeaf(LA)

    // Schedule a reparent frame on sharedRoot, then destroy before that frame runs.
    expect(applyPaneLayoutGeometry(first.host, moved, true)).toBe(true)
    expect(first.pendingFrames).toHaveLength(1)
    const staleCallback = first.pendingFrames.pop()!
    clearPendingReparentBatch(sharedRoot)
    expect(first.panesByLeafId.get(LD)!.webglReparentReattachPending).toBe(false)

    // Mount a second manager on the same root and move a pane; it must schedule and reattach WebGL.
    resetWebglCounters()
    const second = createHarness(initial, sharedRoot)
    second.setActiveLeaf(LA)
    expect(applyPaneLayoutGeometry(second.host, moved, true)).toBe(true)
    expect(second.pendingFrames).toHaveLength(1)

    // A stale callback from the destroyed manager must not disturb the new batch.
    staleCallback(performance.now())
    expect(webglCreateCount).toBe(0)

    second.flushFrames()
    expect(webglCreateCount).toBe(1)
    expect(second.panesByLeafId.get(LD)!.webglAddon).not.toBeNull()
    expect(second.panesByLeafId.get(LD)!.webglReparentReattachPending).toBe(false)
    sharedRoot.remove()
  })

  it('matches fresh full-rebuild DOM, ratios, styles, focus, and WebGL invariants across seeded random chains', () => {
    const ratios: (number | undefined)[] = [undefined, 0.25, 0.3, 0.6, 0.75]
    const makeRng = (seed: number): (() => number) => {
      let s = seed >>> 0
      return () => {
        s = (s * 1664525 + 1013904223) >>> 0
        return s / 2 ** 32
      }
    }
    const shuffle = (ids: string[], nextRand: () => number): string[] => {
      const copy = ids.slice()
      for (let i = copy.length - 1; i > 0; i -= 1) {
        const j = Math.floor(nextRand() * (i + 1))
        ;[copy[i], copy[j]] = [copy[j], copy[i]]
      }
      return copy
    }
    const randomTree = (ids: string[], nextRand: () => number): TerminalPaneLayoutNode => {
      if (ids.length === 1) {
        return leaf(ids[0])
      }
      const cut = 1 + Math.floor(nextRand() * (ids.length - 1))
      return split(
        nextRand() < 0.5 ? 'vertical' : 'horizontal',
        randomTree(ids.slice(0, cut), nextRand),
        randomTree(ids.slice(cut), nextRand),
        ratios[Math.floor(nextRand() * ratios.length)]
      )
    }
    const styleSignature = (el: HTMLElement): unknown => {
      const kids = Array.from(el.children).filter(
        (child): child is HTMLElement =>
          child instanceof HTMLElement && !child.classList.contains('xterm-helper-textarea')
      )
      return {
        cls: el.className,
        flex: el.style.flex,
        minW: el.style.minWidth,
        minH: el.style.minHeight,
        pos: el.style.position,
        inset: el.style.inset,
        ov: el.style.overflow,
        fd: el.style.flexDirection,
        kids: kids.map((child) =>
          child.classList.contains('pane-divider')
            ? `div:${child.className}`
            : styleSignature(child)
        )
      }
    }

    for (let seed = 1; seed <= 100; seed += 1) {
      const nextRand = makeRng(seed)
      const count = 2 + Math.floor(nextRand() * 7)
      const ids = ALL_FUZZ_LEAF_IDS.slice(0, count)
      let current = randomTree(shuffle(ids, nextRand), nextRand)
      const harness = createHarness(current)

      for (let step = 0; step < 12; step += 1) {
        const next = nextRand() < 0.15 ? current : randomTree(shuffle(ids, nextRand), nextRand)
        const focusedLeaf = ids[Math.floor(nextRand() * count)]
        const focusedEl = harness.focusLeaf(focusedLeaf)
        resetWebglCounters()

        applyPaneLayoutGeometry(harness.host, next, true)

        assertValidDomTree(harness.root, next)
        expect(document.activeElement, `focus seed=${seed} step=${step}`).toBe(focusedEl)
        expect(harness.root.querySelectorAll('.pane-divider').length).toBe(count - 1)

        if (nextRand() < 0.7) {
          harness.flushFrames()
          for (const pane of harness.host.panes.values()) {
            expect(pane.webglAddon, `webgl seed=${seed} step=${step}`).not.toBeNull()
            expect(pane.webglReparentReattachPending ?? false).toBe(false)
            expect(webglCreatesByPaneId.get(pane.id) ?? 0).toBeLessThanOrEqual(1)
          }
        }

        const fresh = createHarness(next)
        const top = harness.root.firstElementChild
        const freshTop = fresh.root.firstElementChild
        if (!(top instanceof HTMLElement) || !(freshTop instanceof HTMLElement)) {
          throw new Error('Expected HTMLElement root child')
        }
        expect(styleSignature(top), `style parity seed=${seed} step=${step}`).toEqual(
          styleSignature(freshTop)
        )
        fresh.root.remove()
        current = next
      }

      harness.flushFrames()
      for (const pane of harness.host.panes.values()) {
        expect(pane.webglAddon).not.toBeNull()
        expect(pane.webglReparentReattachPending ?? false).toBe(false)
      }
      harness.root.remove()
    }
  })
})
